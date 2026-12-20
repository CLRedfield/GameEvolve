import { useEffect, useMemo, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { api, active, Dialog, message, type Job, type Result } from './common.js'
import { playable, routeName, promptText } from '../../src/routes.js'
import type { Thread, Manage } from './threads.js'

const comparable = (job: Job) => !active(job) && playable(job)
type Side = { id: string; name: string; job: Job; original?: boolean; tip?: string }
function frames(data: Result, side: Side) {
  const version = side.original ? 0 : data.best
  return (
    data.rounds[version]?.captures.flatMap((capture, scene) =>
      capture.steps.map((name, step) => ({
        scenario: capture.scenario,
        name,
        scene,
        step,
        version,
        id: side.job.id,
      })),
    ) ?? []
  )
}
function Pair({ left, right }: { left: Side; right: Side }) {
  const [data, set] = useState<Result[]>()
  const [error, fail] = useState('')
  const [photos, load] = useState<string[]>()
  const [index, jump] = useState(0)
  const [playing, play] = useState(false)
  const [drag, toggle] = useState(false)
  const [split, slide] = useState(50)
  useEffect(() => {
    let disposed = false
    Promise.all([api.summary(left.job.id), api.summary(right.job.id)])
      .then((r) => {
        if (!disposed) set(r)
      })
      .catch((e) => {
        if (!disposed) fail(message(e))
      })
    return () => {
      disposed = true
    }
  }, [left.job.id, right.job.id])
  const pairs = useMemo(() => {
    if (!data) return []
    const a = frames(data[0], left),
      b = frames(data[1], right)
    return a.flatMap((x) => {
      const y = b.find((y) => y.scenario === x.scenario && y.name === x.name)
      return y ? [[x, y]] : []
    })
  }, [data, left, right])
  const pair = pairs[index]
  useEffect(() => {
    if (!pair) return
    let disposed = false
    fail('')
    load(undefined)
    Promise.all(pair.map(({ id, version, scene, step }) => api.frame(id, version, scene, step)))
      .then((images) => {
        if (!disposed) load(images)
      })
      .catch((e) => {
        if (!disposed) {
          fail(message(e))
          play(false)
        }
      })
    return () => {
      disposed = true
    }
  }, [pair])
  useEffect(() => {
    if (!playing || !photos) return
    const timer = setTimeout(() => jump((i) => (i + 1) % pairs.length), 1250)
    return () => clearTimeout(timer)
  }, [playing, photos, pairs.length])
  if (error) return <p role="alert">{error}</p>
  if (!pair) return <p>{data ? '两个版本没有同名场景和步骤，可分别试玩。' : '正在匹配回放记录…'}</p>
  return (
    <>
      <div className="row wrap pair-actions">
        <select
          aria-label="同步回放位置"
          value={index}
          onChange={(e) => {
            play(false)
            jump(+e.target.value)
          }}
        >
          {pairs.map(([a], i) => (
            <option key={i} value={i}>
              {a.scenario} · {a.name}
            </option>
          ))}
        </select>
        <button className="flat" disabled={pairs.length < 2} onClick={() => play(!playing)}>
          {playing ? <Pause /> : <Play />}
          {playing ? '暂停' : '同步回放'}
        </button>
        <div className="grow" />
        <button className="subtle" onClick={() => toggle(!drag)}>
          {drag ? '并排查看' : '拖动对照'}
        </button>
      </div>
      {!photos ? (
        <div className="frame-missing">加载画面…</div>
      ) : drag ? (
        <div className="preview">
          <div className="compare">
            <img alt="右侧版本" src={photos[1]} />
            <img
              alt="左侧版本"
              className="before"
              src={photos[0]}
              style={{ clipPath: 'inset(0 ' + (100 - split) + '% 0 0)' }}
            />
            <i style={{ left: split + '%' }} />
            <input
              type="range"
              min={0}
              max={100}
              aria-label="拖动对照两版"
              value={split}
              onChange={(e) => slide(+e.target.value)}
            />
          </div>
        </div>
      ) : (
        <div className="pair-photos">
          {photos.map((src, i) => (
            <img src={src} key={i} alt={i ? '右侧版本' : '左侧版本'} />
          ))}
        </div>
      )}
      <small>
        同步显示已录制的同名场景和步骤 · {index + 1} / {pairs.length}，不代表实时游戏帧率。
      </small>
    </>
  )
}

export function VersionCompare({
  thread,
  manage,
  close,
}: {
  thread: Thread
  manage: Manage
  close: () => void
}) {
  const { book, paths, route } = thread
  const options = useMemo(() => {
    const all: Side[] = []
    const seen = new Set<string>()
    for (const r of [...book.routes].sort(
      (a, b) => Number(b.id === book.main) - Number(a.id === book.main),
    )) {
      const path = paths.get(r.id)!
      const last = path.findLast(comparable)
      for (const job of [...path].reverse()) {
        if (!comparable(job) || (seen.has(job.id) && job !== last)) continue
        seen.add(job.id)
        const name =
          routeName(book, r) +
          ' · #' +
          (path.indexOf(job) + 1) +
          (job === last ? ' 保留版' : '') +
          ' · ' +
          (book.marks[job.id] || promptText(job) || '本地检查').slice(0, 30)
        all.push({ id: r.id + ':' + job.id, job, name, tip: job === last ? r.id : undefined })
      }
    }
    const first = thread.turns.find(comparable) ?? all[0].job
    all.push({ id: 'original', job: first, name: '原版 · 首次迭代的输入', original: true })
    return all
  }, [book, paths, thread.turns])
  const [ids, set] = useState(() => {
    const primary = options.find((o) => o.tip === book.main) ?? options[0]
    const other =
      options.find((o) => o.tip === route.id && o !== primary) ?? options.find((o) => o.tip && o !== primary)
    return other ? [primary.id, other.id] : ['original', primary.id]
  })
  const [error, fail] = useState('')
  const sides = ids.map((id) => options.find((o) => o.id === id) ?? options[0])
  return (
    <Dialog title="版本对比" close={close}>
      <div className="version-pair">
        <div className="pair-select">
          {sides.map((side, i) => (
            <div key={i}>
              <select
                aria-label={i ? '右侧版本' : '左侧版本'}
                value={side.id}
                onChange={(e) => {
                  fail('')
                  set(ids.map((old, n) => (n === i ? e.target.value : old)))
                }}
              >
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
              {!side.original && (
                <div className="row wrap">
                  <button
                    className="flat"
                    onClick={() => api.preview(side.job.id).catch((e) => fail(message(e)))}
                  >
                    <Play />
                    试玩{!i ? '左' : '右'}侧
                  </button>
                  {side.tip && side.tip !== book.main && (
                    <button
                      className="flat"
                      disabled={active(thread.latest)}
                      onClick={async () => {
                        await manage({ kind: 'main', id: side.tip! })
                        close()
                      }}
                    >
                      将此分支设为主线
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        <Pair key={ids.join('/')} left={sides[0]} right={sides[1]} />
      </div>
    </Dialog>
  )
}
