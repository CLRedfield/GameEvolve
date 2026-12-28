import { useEffect, useState } from 'react'
import { CircleDot, Flag, Plus, Save, Play, Square, GitBranch, Trash2, MessageSquarePlus } from 'lucide-react'
import { api, Dialog, message, type Job } from '../common.js'
import {
  label,
  tourFeedback,
  type Action,
  type Tour,
  type SavedTour,
  type Recording,
  type TourData,
  type TourResult,
} from '../../../src/studio/tours.js'
import { StepEditor } from './StepEditor.js'
import './workshop.css'

export type WorkshopProps = {
  job: Job
  close: () => void
  created: (job: Job) => void
  reuse: (text: string) => boolean
}
const status = {
  passed: '双测通过',
  observed: '已复现 · 终点尚未设预期',
  failed: '未通过',
  drift: '两次实测有差异',
}
export function Tours({ job, close, created, reuse }: WorkshopProps) {
  const id = job.id
  const [data, read] = useState<TourData>()
  const [draft, edit] = useState<Tour>({ title: '演示 1', view: '', actions: [] })
  const [key, select] = useState<string>()
  const [index, pick] = useState(0)
  const [recording, record] = useState<Recording>()
  const [result, report] = useState<TourResult>()
  const [busy, work] = useState('')
  const [info, say] = useState('')
  const [error, fail] = useState('')
  const [ask, confirm] = useState<'remove' | 'close'>()
  const saved = data?.tours.find((t) => t.id === key)
  const view = data?.views.find((v) => v.id === draft.view)
  const dirty = saved ? JSON.stringify(draft) !== JSON.stringify(saved.tour) : !!draft.actions.length
  const live = !!recording?.active
  const locked = !!busy || live
  const current = draft.actions[index]
  const last = draft.actions.length - 1

  function load(d: TourData, entry?: SavedTour) {
    read(d)
    edit(entry?.tour ?? { title: '演示 ' + (d.tours.length + 1), view: d.views[0]?.id ?? '', actions: [] })
    select(entry?.id)
    pick(0)
    report(undefined)
    record(undefined)
    fail('')
    say('')
    confirm(undefined)
  }
  useEffect(() => {
    let mounted = true
    api
      .tours(id)
      .then((d) => {
        if (mounted) load(d, d.tours[0])
      })
      .catch((e) => fail(message(e)))
    return () => {
      mounted = false
    }
  }, [id])
  function capture(s: Recording) {
    record(s)
    edit((t) => ({ ...t, actions: s.actions }))
    pick(Math.max(0, s.actions.length - 1))
    if (!s.active) say(s.actions.length ? '已结束录制。请核对步骤，再从头双测。' : '没有录到可回放的输入。')
  }
  useEffect(() => {
    if (!live) return
    let mounted = true,
      timer: ReturnType<typeof setTimeout>
    const poll = () => {
      timer = setTimeout(async () => {
        try {
          const s = await api.recordTour(id, 'poll')
          if (mounted) {
            capture(s)
            if (s.active) poll()
          }
        } catch (e) {
          if (mounted) {
            record(undefined)
            fail(message(e))
          }
        }
      }, 500)
    }
    poll()
    return () => {
      mounted = false
      clearTimeout(timer)
    }
  }, [live, id])
  async function run(name: string, fn: () => Promise<void>) {
    fail('')
    say('')
    confirm(undefined)
    work(name)
    try {
      await fn()
    } catch (e) {
      fail(message(e))
    } finally {
      work('')
    }
  }
  function change(next: Tour, keep = false) {
    edit(next)
    if (!keep) report(undefined)
    say('')
    fail('')
    confirm(undefined)
  }
  function steps(a: Action[], i: number) {
    change({ ...draft, actions: a })
    pick(Math.max(0, i))
  }
  async function save() {
    if (!dirty && saved) return saved
    const next = await api.saveTour(id, draft, key)
    select(next.id)
    edit(next.tour)
    report(undefined)
    read((d) => d && { ...d, tours: [next, ...d.tours.filter((t) => t.id !== next.id)] })
    say('已保存到这个版本。')
    return next
  }
  const replay = () =>
    run('正在从头回放两次…', async () => {
      const entry = await save()
      say('')
      report(undefined)
      const checked = await api.testTour(id, entry.id)
      report(checked)
      read(
        (d) =>
          d && {
            ...d,
            tours: d.tours.map((t) => (t.id === entry.id ? { ...t, result: checked.status } : t)),
          },
      )
      pick(Math.max(0, checked.frames.length - 1))
    })
  function exit() {
    if (busy || live) {
      say('请先停止录制或等检查结束。')
      return
    }
    if (dirty) confirm('close')
    else close()
  }
  return (
    <Dialog title="演示与回归" close={exit}>
      <div className="workshop">
        {data && (
          <div className="row wrap workshop-top">
            <select
              aria-label="已保存的演示"
              disabled={locked || dirty}
              value={key ?? ''}
              onChange={(e) =>
                load(
                  data,
                  data.tours.find((t) => t.id === e.target.value),
                )
              }
            >
              <option value="">新演示</option>
              {data.tours.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.tour.title}
                  {t.result ? ' · ' + status[t.result] : ''}
                </option>
              ))}
            </select>
            <button className="subtle" disabled={locked || dirty} onClick={() => load(data)}>
              <Plus />
              新建
            </button>
            {saved && (
              <button
                className="icon"
                aria-label="删除演示"
                disabled={locked}
                onClick={() => confirm('remove')}
              >
                <Trash2 />
              </button>
            )}
            {dirty && (
              <button className="subtle" disabled={locked} onClick={() => load(data, saved)}>
                撤销编辑
              </button>
            )}
            <span className="spacer" />
            <small>{dirty ? '有未保存的修改' : saved ? '已保存在当前版本' : '只在本机录制'}</small>
          </div>
        )}
        {ask && (
          <div role="alert" className="row wrap study-message">
            {ask === 'remove' ? '删除这份演示？已加入的回归路线不受影响。' : '放弃未保存的演示？'}
            <button className="subtle" onClick={() => confirm(undefined)}>
              返回
            </button>
            <button
              className="primary"
              onClick={() =>
                ask === 'close'
                  ? close()
                  : run('删除中', async () => {
                      await api.deleteTour(id, key!)
                      const d = await api.tours(id)
                      load(d, d.tours[0])
                    })
              }
            >
              {ask === 'remove' ? '确认删除' : '放弃并关闭'}
            </button>
          </div>
        )}
        {data && (
          <>
            <div className="fields">
              <label>
                演示名称
                <input
                  disabled={locked}
                  maxLength={48}
                  value={draft.title}
                  onChange={(e) => change({ ...draft, title: e.target.value }, true)}
                />
              </label>
              <label>
                从哪个场景开始
                <select
                  disabled={locked}
                  value={draft.view}
                  onChange={(e) => change({ ...draft, view: e.target.value })}
                >
                  {data.views.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.id} · {v.width} × {v.height}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {!draft.actions.length && !live ? (
              <section className="study-empty">
                <CircleDot />
                <h3>把这段玩法演示一遍</h3>
                <p>游戏将在单独窗口从头开始。按 F8 标记刚才的问题，F9 或关闭游戏结束。</p>
                <p>
                  仅录游戏点击、画布拖动和游戏按键，不录表单内容。
                  {view?.state ? '回放后可选实测状态作为预期。' : '未配置游戏状态，可使用可见文字检查。'}
                </p>
                <div className="row wrap study-start">
                  <button
                    className="primary"
                    disabled={locked}
                    onClick={() =>
                      run('打开独立游戏…', async () => capture(await api.recordTour(id, 'start', draft.view)))
                    }
                  >
                    <CircleDot />
                    开始录制
                  </button>
                  <button
                    className="subtle"
                    disabled={locked}
                    onClick={() => steps([{ gesture: { kind: 'click', click: '#start' }, delay: 250 }], 0)}
                  >
                    <Plus />
                    手动添加步骤
                  </button>
                </div>
              </section>
            ) : (
              <>
                {live && (
                  <div className="row wrap study-message">
                    <CircleDot className="recording" />
                    录制中 · {draft.actions.length} 步
                    <span className="spacer" />
                    <button
                      className="subtle"
                      disabled={!!busy}
                      onClick={() => run('标记中', async () => capture(await api.recordTour(id, 'mark')))}
                    >
                      <Flag />
                      标记问题 F8
                    </button>
                    <button
                      className="primary"
                      disabled={!!busy}
                      onClick={() => run('结束录制…', async () => capture(await api.recordTour(id, 'stop')))}
                    >
                      <Square />
                      结束 F9
                    </button>
                  </div>
                )}
                <div className="tour-layout">
                  <div className="tour-steps">
                    {draft.actions.map((a, i) => (
                      <button key={i} aria-pressed={index === i} onClick={() => pick(i)} disabled={locked}>
                        <span>{i + 1}</span>
                        <strong>{label(a.gesture)}</strong>
                        {a.note && <Flag />}
                        <small>{a.check ? '有预期' : a.delay + ' ms'}</small>
                      </button>
                    ))}
                    <button
                      className="subtle"
                      disabled={locked || draft.actions.length >= 48}
                      onClick={() => {
                        const a = [...draft.actions]
                        a.splice(index + 1, 0, { gesture: { kind: 'wait' }, delay: 300 })
                        steps(a, index + 1)
                      }}
                    >
                      <Plus />
                      插入一步
                    </button>
                  </div>
                  <fieldset disabled={locked}>
                    {current && (
                      <StepEditor
                        action={current}
                        index={index}
                        count={draft.actions.length}
                        state={!!view?.state}
                        frame={result?.frames[index]}
                        update={(a) =>
                          change(
                            { ...draft, actions: draft.actions.map((v, i) => (index === i ? a : v)) },
                            a.gesture === current.gesture && a.delay === current.delay,
                          )
                        }
                        move={(i) => {
                          const a = [...draft.actions]
                          a.splice(index, 1)
                          a.splice(i, 0, current)
                          steps(a, i)
                        }}
                        remove={() =>
                          steps(
                            draft.actions.filter((_, i) => i !== index),
                            Math.min(index, last - 1),
                          )
                        }
                      />
                    )}
                  </fieldset>
                </div>
              </>
            )}
            {recording?.warnings.map((w) => (
              <p key={w} className="study-warning">
                {w}
              </p>
            ))}
            {!!draft.actions.length && !live && (
              <div className="row wrap study-actions">
                <button
                  className="subtle"
                  disabled={locked || !dirty}
                  onClick={() =>
                    run('保存…', async () => {
                      await save()
                    })
                  }
                >
                  <Save />
                  保存演示
                </button>
                <button
                  className="subtle"
                  disabled={locked}
                  onClick={() => {
                    if (!reuse(tourFeedback(draft))) fail('草稿空间不足，请缩短问题描述。')
                    else if (!dirty) close()
                    else say('已填入对话草稿，尚未发送。请保存演示后关闭。')
                  }}
                >
                  <MessageSquarePlus />
                  写入修复草稿
                </button>
                <span className="spacer" />
                <button className="primary" disabled={locked} onClick={replay}>
                  <Play />
                  保存并双测
                </button>
              </div>
            )}
            {result && !dirty && (
              <section className="study-message" role="status">
                <div className="row wrap">
                  <strong>{status[result.status]}</strong>
                  <span className="spacer" />
                  {result.status === 'passed' && (
                    <button
                      className="primary"
                      disabled={locked}
                      onClick={() =>
                        run('重新核对演示…', async () => {
                          const next = await api.promoteTour(id, key!)
                          close()
                          created(next)
                        })
                      }
                    >
                      <GitBranch />
                      加入回归并完整复测
                    </button>
                  )}
                </div>
                {result.errors.map((e, i) => (
                  <p key={i} className="study-warning">
                    {e}
                  </p>
                ))}
                {result.status === 'observed' && <p>请在最后一步点选实测值或设置文字预期，再次双测。</p>}
                {result.status === 'drift' && (
                  <p>
                    状态漂移：
                    {result.frames
                      .filter((f) => f.drift)
                      .map((f) => f.step)
                      .join('、')}
                    。核对种子、等待时间和操作顺序。
                  </p>
                )}
                {result.status === 'passed' && (
                  <small>在后续版本加入路线，不改当前保存点。所有原有检查会一起重跑。</small>
                )}
              </section>
            )}
          </>
        )}
        {busy && (
          <div className="row" role="status">
            {busy}
            {busy.includes('回放') || busy.includes('核对') ? (
              <button className="subtle" onClick={() => api.cancelStudy(id)}>
                取消检查
              </button>
            ) : null}
          </div>
        )}
        {info && <p role="status">{info}</p>}
        {error && (
          <p role="alert" className="study-warning">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  )
}
