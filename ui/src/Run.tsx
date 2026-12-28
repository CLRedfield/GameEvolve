import { region, type Rect } from '../../src/annotation.js'
import { useStudio } from './Studio.js'
import { useEffect, useRef, useState } from 'react'
import {
  Scan,
  BookOpen,
  FolderOpen,
  FolderOutput,
  FileJson,
  FileDiff,
  ExternalLink,
  ChevronDown,
  ImageOff,
  Palette,
  Check,
  Eye,
  GitBranch,
  Play,
  Undo2,
} from 'lucide-react'
import { api, active, message, type Job, type Result } from './common.js'
import './run.css'
import { Changes } from './Changes.js'
import { Reply } from './Reply.js'
import { playable } from '../../src/routes.js'
import { ProducerStatus } from './workshop/ProducerPanel.js'
import { ProductionPlan, TaskPlan, type Control } from './Workflow.js'
import { LiveReply, Activity, ConceptPreview, currentStep, elapsedSeconds, Stages } from './RunActivity.js'
import { Tours } from './workshop/Tours.js'
import { Receipts } from './Guidance.js'

type Round = Result['rounds'][number]
type Props = {
  onExport: (site: string) => void
  job: Job
  show: (id: string) => void
  reuse: (text: string) => boolean
  created: (job: Job) => void
  blocked: boolean
  control: Control
  controlling: boolean
  viewing: (round?: number) => void
}

function Compare({
  job,
  version,
  control,
  scene,
  step,
  design = false,
  attach,
}: {
  design?: boolean
  attach?: (label: string) => boolean
  job: Job
  version: number
  control: number
  scene: number
  step: number
}) {
  const [images, load] = useState<string[]>([])
  const [error, fail] = useState('')
  const [split, slide] = useState(50)
  const [mode, display] = useState<'before' | 'split' | 'after'>('split')
  const [useDesign, setDesign] = useState(false)
  const [drawing, draw] = useState(false)
  const [box, mark] = useState<Rect>()
  const [hint, say] = useState('')
  const start = useRef<number[] | null>(null)
  function point(e: React.PointerEvent<HTMLDivElement>) {
    const { x, y, width, height } = e.currentTarget.getBoundingClientRect()
    const pct = (v: number) => Math.min(100, Math.max(0, Math.round(v * 100)))
    return [pct((e.clientX - x) / width), pct((e.clientY - y) / height)]
  }
  const compare = version > 0 && control >= 0
  const before = compare && mode === 'before'
  const concept = compare && design && images[2]
  const againstDesign = !!concept && useDesign
  const left = againstDesign ? images[2] : images[1]
  const leftLabel = againstDesign ? '设计稿' : control ? '第 ' + control + ' 轮' : '本次输入'
  const rightLabel = job.forkRound ? '手选候选' : '第 ' + version + ' 轮'
  useEffect(() => {
    let cancelled = false
    fail('')
    load([])
    const versions = compare ? [version, control] : [version]
    const frames = versions.map((v) => api.frame(job.id, v, scene, step))
    if (compare && design) frames.push(designPreview(job.id))
    Promise.all(frames)
      .then((photos) => {
        if (!cancelled) load(photos)
      })
      .catch((e) => {
        if (!cancelled) fail(message(e))
      })
    return () => {
      cancelled = true
    }
  }, [job.id, version, control, scene, step, compare, design])
  return (
    <>
      <div className="preview">
        {error ? (
          <div className="frame-missing">
            <ImageOff />
            {error}
          </div>
        ) : images.length ? (
          <div className="compare">
            <img alt={before ? leftLabel : '当前画面'} src={before ? left : images[0]} />
            {drawing && (
              <div
                className="draw-region"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId)
                  start.current = point(e)
                  mark(undefined)
                  say('')
                }}
                onPointerMove={(e) => {
                  if (!start.current) return
                  const [x, y] = start.current,
                    [u, v] = point(e)
                  mark({
                    left: Math.min(x, u),
                    top: Math.min(y, v),
                    right: Math.max(x, u),
                    bottom: Math.max(y, v),
                  })
                }}
                onLostPointerCapture={() => {
                  start.current = null
                }}
              >
                {box && (
                  <span
                    style={{
                      inset:
                        box.top +
                        '% ' +
                        (100 - box.right) +
                        '% ' +
                        (100 - box.bottom) +
                        '% ' +
                        box.left +
                        '%',
                    }}
                  />
                )}
              </div>
            )}
            {compare && mode === 'split' && !drawing && (
              <>
                <img
                  alt={leftLabel}
                  className="before"
                  src={left}
                  style={{ clipPath: 'inset(0 ' + (100 - split) + '% 0 0)' }}
                />
                <i style={{ left: split + '%' }} />
                <input
                  type="range"
                  min={0}
                  max={100}
                  aria-label={againstDesign ? '拖动对比设计稿与实机' : '拖动对比修改前后'}
                  aria-valuetext={`左侧${leftLabel} ${split}%，右侧${rightLabel} ${100 - split}%`}
                  value={split}
                  onChange={(e) => slide(+e.target.value)}
                />
              </>
            )}
          </div>
        ) : (
          <div className="frame-missing">读取实机画面…</div>
        )}
      </div>
      {(compare || attach) && images.length > 0 && (
        <div className="row mark-tools">
          {concept && !drawing && (
            <label className="row compare-option">
              <input
                type="checkbox"
                checked={againstDesign}
                onChange={(e) => {
                  setDesign(e.target.checked)
                  display('split')
                  slide(50)
                  say('')
                }}
              />
              对照设计稿
            </label>
          )}
          {compare && !drawing && (
            <div role="group" className="param-switch compare-views" aria-label="画面对照方式">
              <button aria-pressed={before} onClick={() => display('before')}>
                {leftLabel}
              </button>
              <button
                aria-pressed={mode === 'split'}
                onClick={() => {
                  display('split')
                  slide(50)
                }}
              >
                拖动对照
              </button>
              <button aria-pressed={mode === 'after'} onClick={() => display('after')}>
                {rightLabel}
              </button>
            </div>
          )}
          {attach && !(againstDesign && before) && (
            <>
              <button
                className="flat"
                onClick={() => {
                  draw(!drawing)
                  mark(undefined)
                  say('')
                }}
              >
                <Scan />
                {drawing ? '取消框选' : '框选反馈'}
              </button>
              <small role="status">
                {hint ||
                  (drawing
                    ? `拖动框选${compare ? (before ? leftLabel : rightLabel) : '当前画面'}，随下一条迭代消息附上整帧与坐标。`
                    : '')}
              </small>
              {drawing && box && box.left < box.right && box.top < box.bottom && (
                <button
                  className="subtle"
                  onClick={() => {
                    if (!attach(region(job.id, before ? control : version, scene, step, box)))
                      return say('输入框字数已满，请先精简内容。')
                    draw(false)
                    say('已附到输入框，请补充改进要求。')
                  }}
                >
                  附到下一条
                </button>
              )}
            </>
          )}
        </div>
      )}
    </>
  )
}

function ButtonFeedback({
  id,
  round,
  scene,
  step,
}: {
  id: string
  round: Round
  scene: number
  step: number
}) {
  const [images, show] = useState<string[]>()
  useEffect(() => {
    let stale = false
    api.buttonFrames(id, round.index, scene, step).then(
      (urls) => {
        if (!stale) show(urls)
      },
      () => {
        if (!stale) show([])
      },
    )
    return () => {
      stale = true
    }
  }, [id, round.index, scene, step])
  if (!images?.length) return images ? <small>这次的按钮抽测图已不可用。</small> : null
  return (
    <section className="button-states" aria-label="按钮反馈">
      <small title={round.testedButton}>按钮实测 · {round.testedButton}</small>
      <div>
        {['常态', '聚焦', '悬停', '按下'].map((label, i) => (
          <figure key={label}>
            <img alt={label + '实机局部'} src={images[i]} />
            <figcaption>{label}</figcaption>
          </figure>
        ))}
      </div>
    </section>
  )
}

function QualityTrend({ data, show }: { data: NonNullable<Result['trend']>; show: (id: string) => void }) {
  const { history, before, retained, different } = data
  const rows = [
    ...history.map((h) => ({
      ...h,
      label: new Date(h.time).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }),
    })),
    { id: '', label: '本次输入', point: before },
    { id: '', label: '本次保留', point: retained },
  ]
  const worst = Math.max(1, ...rows.map((r) => r.point.issues))
  const ratio = (n: number, m: number) => (m ? n + '/' + m : '—')
  const timing = rows.some((r) => r.point.p95 !== undefined)
  const controls = rows.some((r) => r.point.controls)
  const probes = rows.some((r) => r.point.probes)
  const outcomes = rows.some((r) => r.point.wins + r.point.losses)
  const visual = { candidate: '新版本胜', tie: '持平', best: '对照胜' }
  return (
    <details className="quality-trend">
      <summary>
        版本趋势 · 待解决 {before.issues} → {retained.issues} 项<ChevronDown />
      </summary>
      <div className="trend-scroll" tabIndex={0} role="region" aria-label="同条件版本实测">
        <table>
          <thead>
            <tr>
              <th>版本</th>
              <th>未通过</th>
              {probes && <th>完整显示</th>}
              {controls && <th>可操作</th>}
              {timing && <th>P95 毫秒</th>}
              {outcomes && <th>胜 / 负</th>}
              <th>画面对照</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ id, label, point: p }) => (
              <tr key={id || label}>
                <th scope="row">
                  {id ? (
                    <button className="flat" title="打开该次任务" onClick={() => show(id)}>
                      {label}
                    </button>
                  ) : (
                    label
                  )}
                </th>
                <td>
                  <span className="issue-mark">
                    <i style={{ width: (p.issues / worst) * 100 + '%' }} />
                  </span>
                  {p.issues}
                </td>
                {probes && <td>{ratio(p.visible, p.probes)}</td>}
                {controls && <td>{ratio(p.ready, p.controls)}</td>}
                {timing && <td>{p.p95?.toFixed(1) ?? '—'}</td>}
                {outcomes && <td>{p.wins + p.losses ? p.wins + ' / ' + p.losses : '—'}</td>}
                <td>{p.visual ? visual[p.visual] : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>
        {history.length
          ? '上方为同项目最近 ' + history.length + ' 个同条件保留版，点击时间可查看。'
          : '暂无更早的同条件记录。'}
        {different > 0 ? ' 已排除 ' + different + ' 次不同条件的测试。' : ''} 未通过项不含主观画面意见。
        {timing ? 'P95 要求各场景采满 1 秒和 60 个帧间隔，取最慢场景。' : ''}
        {outcomes ? '胜负只计最后一帧有明确结果的回放，不代表玩家胜率。' : ''}画面对照只与当轮对照版比较，—
        表示无数据。
      </small>
    </details>
  )
}

function sameFrame(a: Round | undefined, b: Round, scene: number, step: number) {
  const left = a?.captures[scene]
  const right = b.captures[scene]
  return (
    !!left &&
    !!right &&
    left.scenario === right.scenario &&
    !!left.steps[step] &&
    left.steps[step] === right.steps[step]
  )
}
function matchingFrame(data: Result, round?: Round) {
  const position = round?.previewFrame
  if (!position || !round) return
  const { scene, step } = position
  if (sameFrame(data.rounds[round.parent ?? 0], round, scene, step)) return position
}

// The screenshot pair is fetched only when this part of the transcript is visible.
function hasDesign(data: Result, round: Round | undefined, scene?: number, step?: number) {
  const design = data.concept
  const capture = scene === undefined ? undefined : round?.captures[scene]
  return !!(
    design?.accepted &&
    design.hasImage &&
    design.frame &&
    capture &&
    step !== undefined &&
    design.frame.scenario === capture.scenario &&
    design.frame.step === capture.steps[step]
  )
}

// Losing optional art must never prevent viewing the real gameplay captures.
async function designPreview(id: string) {
  return (await api.concept(id).catch(() => null)) || ''
}

function FirstLook({ job, data, open }: { job: Job; data: Result; open: () => void }) {
  const slot = useRef<HTMLDivElement>(null)
  const [pair, show] = useState<string[]>()
  const round = data.rounds[data.best]
  const frame = matchingFrame(data, round)
  const { scene, step } = frame ?? {}
  const design = hasDesign(data, round, scene, step)
  useEffect(() => {
    show(undefined)
    if (!slot.current || scene === undefined || step === undefined || !round) return
    let cancelled = false
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        observer.disconnect()
        const frames = [round.parent ?? 0, round.index].map((index) => api.frame(job.id, index, scene, step))
        if (design) frames.splice(1, 0, designPreview(job.id))
        Promise.all(frames)
          .then((images) => {
            if (!cancelled) show(images.filter(Boolean))
          })
          .catch(() => {}) // The full comparison still offers per-frame error messages.
      },
      { rootMargin: '120px' },
    )
    observer.observe(slot.current)
    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [job.id, round, scene, step, design])
  if (!frame || !round) return null
  const capture = round.captures[frame.scene]
  return (
    <div ref={slot} className="first-look">
      {pair && (
        <button
          type="button"
          className={pair.length === 3 ? 'has-design' : ''}
          onClick={open}
          aria-label={pair.length === 3 ? '放大查看设计稿与改动前后的实机对照' : '放大查看改动前后的实机对照'}
        >
          {pair.map((src, i) => (
            <span key={i}>
              <img
                src={src}
                alt={!i ? '修改前的实机画面' : i === pair.length - 1 ? '新版实机画面' : '设计稿，非实机'}
              />
              <strong>
                {!i ? (round.parent ? '上一版' : '改前') : i === pair.length - 1 ? '改后实机' : '设计稿'}
              </strong>
            </span>
          ))}
          <small>
            <span>
              {capture.scenario} / {capture.steps[frame.step]} · 已复测
            </span>
            <span>
              <Scan /> 放大对照
            </span>
          </small>
        </button>
      )}
    </div>
  )
}

const names = {
  state: '状态',
  text: '文字',
  p95: '帧间隔 P95',
  response_ms: '响应时间',
  font: '字号',
  width: '宽度',
  height: '高度',
  ready: '可操作控件',
  scene: '场景',
  component: '组件数',
}
function Measurements({ data }: { data: Result }) {
  if (!data.measured || data.best <= 0) return null
  const { baseline, retained } = data.measured
  const grouped = retained.length > 3
  const metrics = retained.flatMap((b, index) => {
    const a = baseline[index]
    if (!a || !a.count || !b.count || b.metric !== a.metric || b.key !== a.key) return []
    const numeric = a.mean !== undefined && b.mean !== undefined
    const unit = ['response_ms', 'p95'].includes(b.metric)
      ? ' ms'
      : data.engine === 'web' && ['width', 'height', 'font'].includes(b.metric)
        ? ' px'
        : ''
    const label =
      (grouped && b.scenario && b.scenario !== '*' ? b.scenario + ' / ' : '') +
      (b.step && b.step !== '*' ? b.step + ' · ' : '') +
      (b.key === '*' ? '' : b.key + ' ') +
      (['state', 'text'].includes(b.metric) ? '' : names[b.metric])
    const format = (value: typeof b) =>
      numeric ? Number(value.mean!.toFixed(3)) + unit : value.passed + '/' + value.count + ' 达标'
    const from = format(a),
      to = format(b)
    if (!grouped && from === to) return []
    return [
      <li key={index} title={b.passed + ' / ' + b.count + ' 次达标'}>
        <span>
          {label}
          {numeric && (a.count > 1 || b.count > 1) ? '均值' : ''}
        </span>
        <span>
          {from !== to && from + ' → '}
          <strong>{to}</strong>
          {grouped && numeric && (b.passed === b.count ? ' · 达标' : ' · 未达标')}
        </span>
      </li>,
    ]
  })
  if (!metrics.length) return null
  const list = (
    <ul className="measured" aria-label="实测结果">
      {metrics}
    </ul>
  )
  if (!grouped || metrics.length !== retained.length) return list
  const passed = retained.filter((m) => m.count && m.passed === m.count).length
  return (
    <details className="check-results">
      <summary>
        {passed === retained.length
          ? passed + ' 项检查全部通过'
          : passed + ' / ' + retained.length + ' 项检查通过'}
        <ChevronDown />
      </summary>
      {list}
    </details>
  )
}

function Evidence({
  job,
  data,
  created,
  blocked,
  selected,
  select,
  reuse,
}: Pick<Props, 'job' | 'created' | 'blocked' | 'reuse'> & {
  data: Result
  selected?: number
  select: (n: number) => void
}) {
  const [origin, original] = useState(false)
  const [[scene, step], jump] = useState(() => {
    const frame = matchingFrame(data, data.rounds[selected ?? data.best])
    return frame ? [frame.scene, frame.step] : [0, 0]
  })
  const [busy, lock] = useState(false)
  const [error, fail] = useState('')
  const round = data.rounds[selected ?? data.best]
  if (!round) return data.has_start ? <Compare job={job} version={-1} control={0} scene={0} step={0} /> : null
  const observation = round.captures[scene]?.observations?.[step]
  const timeline = round.captures[scene]?.timeline
  const previous =
    round.parent ??
    data.rounds.findLast((r) => r.decision === 'accepted' && r.index < round.index)?.index ??
    0
  const hasOrigin = sameFrame(data.rounds[0], round, scene, step)
  const control = origin && hasOrigin ? 0 : previous
  const label = (r: Round) => {
    if (!r.index) return '本次输入'
    if (r.decision === 'manual') return '手选候选 · 来源第 ' + job.forkRound + ' 轮'
    return (
      '第 ' + r.index + ' 轮 · ' + (r.prototype ? '备选原型' : r.decision === 'accepted' ? '保留' : '撤回')
    )
  }
  const rejected = data.rounds.filter((r) => r.decision === 'rejected' && !r.forkBlock)
  const choose = (n: number) => {
    select(n)
    const frame = matchingFrame(data, data.rounds[n])
    jump(frame ? [frame.scene, frame.step] : [0, 0])
    fail('')
  }
  const fork = async () => {
    if (busy || blocked) return
    lock(true)
    fail('')
    try {
      created(await api.fork(job.id, round.index))
    } catch (e) {
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  return (
    <div className="evidence">
      <div className="row wrap">
        <h3>
          <Eye />
          实机对照
        </h3>
        <div className="grow" />
        <select aria-label="查看版本" value={round.index} onChange={(e) => choose(+e.target.value)}>
          {data.rounds.map((r) => (
            <option key={r.index} value={r.index}>
              {label(r)}
              {r.index === data.best && r.decision !== 'manual' ? ' · 保留版' : ''}
            </option>
          ))}
        </select>
        {round.captures[scene]?.steps.length > 0 && (
          <select
            aria-label="回放位置"
            value={scene + ':' + step}
            onChange={(e) => {
              const [a, b] = e.target.value.split(':')
              jump([+a, +b])
            }}
          >
            {round.captures.flatMap((c, i) =>
              c.steps.map((s, j) => (
                <option key={i + ':' + j} value={i + ':' + j}>
                  {c.scenario} / {s}
                </option>
              )),
            )}
          </select>
        )}
      </div>
      {['partial', 'passed'].includes(job.status) && !!rejected.length && (
        <div className="row wrap fork-actions">
          <small>其他候选</small>
          {rejected.map((r) => (
            <button
              key={r.index}
              className="flat"
              aria-pressed={r.index === round.index}
              title={r.hypothesis}
              onClick={() => choose(r.index)}
            >
              第 {r.index} 轮 · {r.prototype ? '原型' : '撤回'}
            </button>
          ))}
          {round.decision === 'rejected' && (
            <button className="flat" onClick={() => choose(data.best)}>
              回到保留版
            </button>
          )}
        </div>
      )}
      {!!previous && hasOrigin && (
        <label className="row compare-option">
          <input type="checkbox" checked={origin} onChange={(e) => original(e.target.checked)} />
          与本次输入对比，替代第 {previous} 轮
        </label>
      )}
      {round.captures[scene]?.steps[step] && (
        <Compare
          key={[round.index, control, scene, step].join(':')}
          job={job}
          version={round.index}
          design={hasDesign(data, round, scene, step)}
          control={sameFrame(data.rounds[control], round, scene, step) ? control : -1}
          attach={
            !active(job)
              ? (label) =>
                  reuse(
                    label +
                      ' ' +
                      round.captures[scene].scenario +
                      ' · ' +
                      round.captures[scene].steps[step] +
                      '：',
                  )
              : undefined
          }
          scene={scene}
          step={step}
        />
      )}
      {round.testedButton && round.previewFrame?.scene === scene && round.previewFrame.step === step && (
        <ButtonFeedback
          key={[job.id, round.index, scene, step].join(':')}
          id={job.id}
          round={round}
          scene={scene}
          step={step}
        />
      )}
      {timeline && (
        <details className="replay-observation">
          <summary>
            操作时间线 · {timeline.length} 个采样点
            <ChevronDown />
          </summary>
          <div className="replay-events">
            {timeline.map((event, i) => (
              <button
                type="button"
                key={i}
                className="flat"
                aria-current={step === i ? 'step' : undefined}
                onClick={() => jump([scene, i])}
              >
                <span>{event.atMs} ms</span>
                <span>
                  {event.step}
                  {event.sinceInputMs !== undefined && <small> · 输入后 {event.sinceInputMs} ms</small>}
                  {!!event.changed.length && <small> · 状态变化：{event.changed.join('、')}</small>}
                </span>
              </button>
            ))}
          </div>
          <small>时间包含等待、输入驱动及采样开销。这里记录的是看到变化的时刻，不是设备延迟。</small>
        </details>
      )}
      {observation && (
        <details className="replay-observation">
          <summary>
            实机观察
            {observation.scene
              ? ' · ' +
                (observation.previousScene ? observation.previousScene + ' → ' : '') +
                observation.scene
              : ''}
            <ChevronDown />
          </summary>
          <p>
            采样 {observation.sampled} 个节点{observation.truncated ? '（部分）' : ''} ·{' '}
            {observation.fields ? observation.fields + ' 个状态字段' : '无可读状态字段'}
            {observation.changed !== undefined ? ' · 较上一步变化 ' + observation.changed + ' 项' : ''}
          </p>
          {!!observation.components.length && <p>组件：{observation.components.join('、')}</p>}
          {!!observation.appeared.length && <p>新出现：{observation.appeared.join('、')}</p>}
          {!!observation.disappeared.length && <p>不再出现：{observation.disappeared.join('、')}</p>}
          <small>仅比较采样到的节点，不据此推断隐藏状态或对象是否被删除。</small>
        </details>
      )}
      {round.decision === 'rejected' &&
        ['partial', 'passed'].includes(job.status) &&
        (round.forkBlock ? (
          <small>{round.forkBlock}，不能从本轮开分支。</small>
        ) : (
          <div className="row wrap fork-actions">
            <button className="subtle" disabled={blocked || busy} onClick={fork}>
              <GitBranch />
              从第 {round.index} 轮开分支
            </button>
            <small>{blocked ? '当前任务结束后可用' : '本地复测后可继续修改，不覆盖旧版，不调用模型。'}</small>
          </div>
        ))}
      {error && <p role="alert">{error}</p>}
      <div className="round-desc">
        <strong>{round.hypothesis}</strong>
        <p>{round.reason}</p>
        {round.summary && <p>{round.summary}</p>}
        {round.refinement && <p>风格调整：{round.refinement}</p>}
      </div>
      {!!round.issues.length && (
        <details className="issues">
          <summary>
            待解决 · {round.issues.length} 项<ChevronDown />
          </summary>
          {round.issues.map((issue, i) => (
            <div key={i}>
              <small>{[issue.scenario, issue.step, issue.probe].filter(Boolean).join(' / ')}</small>
              <strong>{issue.message}</strong>
              <p>
                当前：{issue.actual}　目标：{issue.target}
              </p>
            </div>
          ))}
        </details>
      )}
    </div>
  )
}

export function Run({ onExport, job, show, reuse, created, blocked, viewing, control, controlling }: Props) {
  const [opening, setOpening] = useState(false)
  const [tours, teach] = useState(false)
  const [transferring, setTransferring] = useState(false)
  const [exported, confirmExport] = useState('')
  const exportProject = async () => {
    setOpening(true)
    fail('')
    try {
      const path = await api.exportProject(job.id)
      if (path) {
        onExport(path)
        confirmExport(path)
      }
    } catch (e) {
      fail(message(e))
    } finally {
      setOpening(false)
    }
  }
  const delivery = job.delivery
  const undo = !!delivery && ['applied', 'applying', 'restoring'].includes(delivery.state)
  const applied = delivery?.state === 'applied'
  const transfer = async () => {
    setOpening(true)
    setTransferring(true)
    fail('')
    let written = false
    try {
      const ok = await api.transfer(job.id, undo)
      if (ok && !undo && data?.engine !== 'unity') {
        written = true
        await api.preview(job.id, true)
      }
    } catch (e) {
      fail((written ? '已采纳到原工程，但未能启动试玩。你仍可撤销采纳。' : '') + message(e))
    } finally {
      setTransferring(false)
      setOpening(false)
    }
  }
  const preview = async (first = false) => {
    setOpening(true)
    fail('')
    try {
      await api.preview(job.id, first ? 'first' : false)
    } catch (e) {
      fail('无法启动试玩：' + message(e))
    } finally {
      setOpening(false)
    }
  }
  const [data, load] = useState<Result>()
  const [selected, select] = useState<number>()
  const comparison = useRef<HTMLDivElement>(null)
  const studio = useStudio()
  const [expanded, expand] = useState(false)
  const choose = (n: number) => {
    select(n)
    viewing(n === data?.best ? undefined : n)
  }
  const compare = (n: number) => {
    choose(n)
    expand(true)
    requestAnimationFrame(() => comparison.current?.scrollIntoView({ block: 'start' }))
  }
  const [error, fail] = useState('')
  const live = active(job)
  const last = job.logs.at(-1)
  // No report exists for planner-only steps. Read the snapshot on a real
  // checkpoint (or completion), not for every token of a plan/answer.
  const readSummary = !job.workflow || (!job.workflow.readonly && (!live || !!job.checkpoint))
  const canPlay = playable(job)
  useEffect(() => {
    if (!readSummary) return
    let cancelled = false
    const timer = setTimeout(
      () =>
        api
          .summary(job.id)
          .then((value) => {
            if (!cancelled) {
              fail('')
              load(value)
            }
          })
          .catch((e) => {
            if (!cancelled) fail(message(e))
          }),
      live ? 180 : 0,
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [job.id, job.status, last, job.logs.length, readSummary, canPlay])
  const style = data?.style
  const unity = data?.engine === 'unity'
  const adopt =
    !job.exportOnly &&
    !job.task.create &&
    !data?.detached &&
    !live &&
    !job.forkRound &&
    job.checkpoint &&
    job.originalSite &&
    (undo ||
      (job.status === 'passed' &&
        data?.has_play &&
        data.has_config &&
        canPlay &&
        (!!delivery?.files.length ||
          (!delivery && !!job.changes?.files.length && job.archiveDigest?.length === 64)) &&
        (!delivery?.blocked || delivery.blocked.startsWith('版本含新素材'))))
  const target = job.originalSite?.split(/[\\/]/).pop()
  return (
    <>
      <div role="status">{live ? <LiveReply job={job} /> : <Reply value={currentStep(job, data)} />}</div>
      {job.producer && <ProducerStatus job={job} />}
      {job.firstPlayableAt && (live || (job.workflow?.production?.proofs.length ?? 0) > 1) && (
        <div className="stage-play">
          <button className="subtle" disabled={opening} onClick={() => preview(true)}>
            <ExternalLink /> 试玩本次首版
          </button>
          <span>已独立复测 · 不受后续修改影响</span>
        </div>
      )}
      {job.workflow?.production && <ProductionPlan flow={job.workflow} />}
      {live && job.workflow && <TaskPlan job={job} control={control} disabled={controlling} />}
      {live && job.task.mode === 'local' && !job.forkRound && <Stages job={job} />}
      {(data?.error || error) && <p role="alert">{data?.error || error}</p>}
      {job.storageNotice && <p role="alert">{job.storageNotice}</p>}
      {exported && (
        <p role="status">已导出工程副本：{exported}。可从「最近项目」重新打开，原会话仍从保留版继续。</p>
      )}
      {data?.concept?.hasImage && (live || !data.best) && <ConceptPreview job={job} concept={data.concept} />}
      {!live && data && canPlay && (
        <>
          {!expanded && data.best > 0 && data.rounds[data.best]?.previewFrame && (
            <FirstLook job={job} data={data} open={() => compare(data.best)} />
          )}
          <Measurements data={data} />
        </>
      )}
      {adopt && (
        <div className="adoption row wrap">
          <button
            className={applied ? 'subtle' : 'primary'}
            disabled={blocked || opening}
            onClick={transfer}
            title={
              undo
                ? '恢复采纳前的原工程，不影响试玩副本'
                : '将通过验收的改动写入 ' + job.originalSite + (unity ? '' : ' 并从原工程启动游戏')
            }
          >
            {undo ? <Undo2 /> : <Check />}
            {transferring
              ? '处理中…'
              : applied
                ? '撤销采纳'
                : undo
                  ? '恢复原文件'
                  : unity
                    ? '采纳到原工程'
                    : '采纳并试玩'}
          </button>
          {data?.has_play && canPlay && (
            <button
              className={applied ? 'primary' : 'subtle'}
              disabled={opening}
              onClick={
                applied && !unity
                  ? async () => {
                      setOpening(true)
                      fail('')
                      try {
                        await api.preview(job.id, true)
                      } catch (e) {
                        fail('无法启动试玩：' + message(e))
                      } finally {
                        setOpening(false)
                      }
                    }
                  : () => preview()
              }
              title={applied && !unity ? '从原工程启动游戏' : '只打开验收副本，不修改原工程'}
            >
              <Play />
              {applied && !unity ? '试玩原工程' : '仅试玩'}
            </button>
          )}
          <span role="status" title={job.originalSite}>
            {applied
              ? '已采纳到 ' + target
              : undo
                ? '上次写入中断，请先恢复'
                : delivery?.state === 'restored'
                  ? '已撤销，原文件已恢复'
                  : delivery?.files.length && !delivery.blocked
                    ? '写入原工程 · 共 ' + delivery.files.length + ' 个文件 · 可撤销'
                    : '写入原工程 · 可撤销'}
          </span>
        </div>
      )}
      {!adopt &&
        !live &&
        data?.has_play &&
        canPlay &&
        job.writeMode === 'isolate' &&
        !!job.changes?.files.length && (
          <div className="row copy-location">
            修改只保存在副本里，原工程未变。
            <button className="flat" onClick={() => api.reveal(job.id, 'play')}>
              <FolderOpen />
              打开副本
            </button>
          </div>
        )}
      {job.exportOnly && (
        <div className="study-message">
          {job.replacement && (
            <>
              <strong>局部换图 · {job.replacement.path}</strong>
              <p>{job.replacement.note}</p>
              <button className="flat" onClick={() => show(job.replacement!.source)}>
                查看换图前的版本
              </button>
            </>
          )}
          <small>此分支仅导出副本，不写回原工程。</small>
        </div>
      )}
      {job.revision && (
        <p className="study-message">
          {job.checkpoint
            ? '变更分支已建档。仅复测原有功能，新要求仍待实现和验收。'
            : '未产生新的验收依据，旧版本仍在原分支。'}
          <button className="flat" onClick={() => show(job.revision!.source)}>
            查看原版本
          </button>
        </p>
      )}
      <Receipts job={job} show={show} reuse={reuse} />
      {data && (
        <div className={'row artifacts wrap' + (adopt ? ' after-adoption' : '')}>
          {adopt && data.has_play && (
            <button className="subtle" onClick={() => api.reveal(job.id, 'play')}>
              <FolderOpen />
              打开副本
            </button>
          )}
          {!adopt && data.has_play && data.has_config && canPlay && (
            <button
              className={job.status === 'failed' || job.status === 'stopped' ? 'subtle' : 'primary'}
              disabled={opening}
              onClick={() => preview()}
              title="打开保留的游戏副本，Unity 项目使用对应版本的编辑器"
            >
              <Play />
              {opening
                ? '正在打开…'
                : data.engine === 'unity'
                  ? '用 Unity 打开副本'
                  : live || job.status === 'failed' || job.status === 'stopped'
                    ? '试玩当前保存点'
                    : job.forkRound
                      ? '试玩分支'
                      : '试玩保留版'}
            </button>
          )}
          {!live &&
            ['passed', 'partial'].includes(job.status) &&
            data.rounds
              .filter((r) => r.prototype && !r.forkBlock)
              .map((r) => (
                <button
                  key={r.index}
                  className="subtle"
                  title={r.hypothesis}
                  onClick={() => compare(r.index)}
                >
                  <GitBranch />
                  查看第 {r.index} 轮原型
                </button>
              ))}
          {!!data.rounds.length && (
            <button
              className="subtle"
              aria-expanded={expanded}
              onClick={() => {
                if (expanded) viewing()
                else {
                  viewing(selected === data.best ? undefined : selected)
                  requestAnimationFrame(() => comparison.current?.scrollIntoView({ block: 'nearest' }))
                }
                expand(!expanded)
              }}
            >
              <Eye />
              {expanded ? '收起对照' : '实机对照'}
            </button>
          )}
          {!live && data.exportable && !unity && (
            <button className="subtle" disabled={blocked || opening} onClick={() => teach(true)}>
              <Scan />
              演示与回归
            </button>
          )}
          {tours && <Tours job={job} created={created} close={() => teach(false)} reuse={reuse} />}
          {!live && data.exportable && (
            <button
              className="subtle"
              onClick={exportProject}
              disabled={opening || blocked}
              title="从验收时的快照新建独立工程，包含游戏文件，不含对话和报告。不会覆盖原工程。"
            >
              <FolderOutput />
              {job.producer && job.producer.phase !== 'delivered' ? '导出阶段副本' : '导出工程副本'}
            </button>
          )}
          {!live && job.task.mode === 'pi' && job.lesson && (
            <button className="subtle" onClick={() => studio.open({ job, note: true })}>
              <BookOpen />
              {job.lesson ? '查看经验建议' : '记录经验'}
            </button>
          )}
          {data.has_report && (
            <button className="subtle" onClick={() => api.reveal(job.id, 'report')}>
              <ExternalLink />
              完整报告
            </button>
          )}
          {!live && job.task.mode === 'init' && data.has_config && (
            <button className="subtle" onClick={() => api.reveal(job.id, 'config')}>
              <FileJson />
              编辑配置
            </button>
          )}
        </div>
      )}
      {data && (expanded || job.task.mode === 'init') && (
        <div ref={comparison} className="compare-anchor">
          <Evidence
            key={selected}
            selected={selected}
            select={choose}
            data={data}
            job={job}
            reuse={reuse}
            created={created}
            blocked={blocked}
          />
        </div>
      )}
      <Changes job={job} result={data} />
      <details className="more-run inspection">
        <summary>
          运行详情{job.ended ? ' · ' + elapsedSeconds(job, job.ended) + ' 秒' : ''}
          {data?.coverage ? ' · ' + data.coverage.scenes + ' 个场景' : ''}
          <ChevronDown />
        </summary>
        {!live && job.workflow && <TaskPlan job={job} control={control} disabled={controlling} />}
        {data?.stages && data.stages.length + (data.pending?.length ?? 0) > 1 && (
          <div className="live-updates">
            {data.stages.map((s, i) => (
              <div key={i} title={s.reason}>
                {i + 1}. {s.title} ·{' '}
                {s.status === 'passed'
                  ? '已通过'
                  : s.status === 'failed'
                    ? '未通过'
                    : live
                      ? '验证中'
                      : '部分完成'}
              </div>
            ))}
            {data.pending?.map((goal, i) => (
              <div key={'pending' + i}>
                {goal} · {live ? '待处理' : '未完成'}
              </div>
            ))}
          </div>
        )}
        {job.logs.some((l) => l.startsWith('沿用风格卡')) && (
          <small className="reuse-note">{job.logs.find((l) => l.startsWith('沿用风格卡'))}</small>
        )}
        <Activity job={job} result={data} compare={compare} />
        {!!data?.signals?.length && (
          <details className="replay-observation">
            <summary>
              首屏可读字段 · {data.signals.length}
              <ChevronDown />
            </summary>
            <p>{data.signals.join('、')}</p>
            <small>可用 @auto 读取。这里只表示发现了字段，不代表已经验证其含义或变化。</small>
          </details>
        )}
        {data?.trend && <QualityTrend data={data.trend} show={show} />}
        {(!!job.usedPatterns?.length || !!job.learnedCount) && (
          <details className="replay-observation">
            <summary>
              实测经验 · 参考 {job.usedPatterns?.length ?? 0} 条 · 积累 {job.learnedCount ?? 0} 条
              <ChevronDown />
            </summary>
            {job.usedPatterns?.map((h) => <p key={h}>{h}</p>)}
          </details>
        )}
        {!live && job.task.mode === 'pi' && !job.lesson && (
          <button className="flat" onClick={() => studio.open({ job, note: true })}>
            <BookOpen />
            记录经验
          </button>
        )}
        {data && (
          <div className="row artifacts wrap">
            {data.has_play && playable(job) && (
              <button className="subtle" onClick={() => api.reveal(job.id, 'play')}>
                <Check />
                {job.forkRound ? '人工分支目录' : '保留版目录'}
              </button>
            )}
            {data.has_config && !live && job.task.mode !== 'init' && (
              <button className="subtle" onClick={() => api.reveal(job.id, 'config')}>
                <FileJson />
                编辑配置
              </button>
            )}
            {data.has_patch && (
              <button className="subtle" onClick={() => api.reveal(job.id, 'patch')}>
                <FileDiff />
                查看补丁
              </button>
            )}
            {data.has_folder && (
              <button className="subtle" onClick={() => api.reveal(job.id, 'folder')}>
                <FolderOpen />
                输出目录
              </button>
            )}
          </div>
        )}
        {data?.concept && (!data.concept.hasImage || (!live && !!data.best)) && (
          <details className="more-run">
            <summary>
              示意图 · {data.concept.accepted ? '已采用' : '未采用'}
              <ChevronDown />
            </summary>
            <ConceptPreview job={job} concept={data.concept} />
          </details>
        )}
        {style?.name && (
          <details className="stylecard">
            <summary>
              <Palette />
              风格卡{style.version ? ' v' + style.version : ''} · {style.name}
              <ChevronDown />
            </summary>
            <p>{style.brief}</p>
            <div className="row palette wrap">
              {Object.entries(style.palette ?? {}).map(([name, color]) => (
                <span key={name} title={color}>
                  <i style={{ background: color }} />
                  {name}
                </span>
              ))}
            </div>
            <ul>{style.rules?.map((rule, i) => <li key={i}>{rule}</li>)}</ul>
            {!!style.refinements?.length && (
              <>
                <h4>保留的调整与偏好</h4>
                <ul>
                  {style.refinements.map((rule, i) => (
                    <li key={i}>{rule}</li>
                  ))}
                </ul>
              </>
            )}
            {!!style.alternatives?.length && (
              <>
                <h4>备选方向</h4>
                <ul>
                  {style.alternatives.map((rule, i) => (
                    <li key={i}>{rule}</li>
                  ))}
                </ul>
              </>
            )}
          </details>
        )}
      </details>
    </>
  )
}
