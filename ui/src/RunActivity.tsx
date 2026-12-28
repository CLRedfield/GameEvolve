import { describeUsage } from '../../src/storage/meter.js'
import type { RunProgress } from '../../src/core/contracts.js'
import { Reply } from './Reply.js'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  ChevronDown,
  Image,
  Maximize2,
  Sparkles,
  Terminal,
  ScanEye,
  Cpu,
  FileCode2,
  CircleCheck,
} from 'lucide-react'
import { active, api, Dialog, message, type Job, type Result } from './common.js'

export function Consumption({ job }: { job: Job }) {
  const u = job.usage
  if (!u?.calls) return null
  return (
    <details className="usage">
      <summary>{describeUsage(u)}</summary>
      {u.reported > 0 && (
        <p>
          输入 {u.input} · 输出 {u.output} · 缓存读写 {u.cached} tokens
        </p>
      )}
      <p>
        {u.calls > u.reported && u.calls - u.reported + ' 次请求没有用量回执。'}
        {u.priced ? '参考价来自模型目录或服务回执，不是订阅账单。' : '没有价格数据，未估算费用。'}
        重试和工具追问计入调用上限。
      </p>
    </details>
  )
}

export function elapsedSeconds(job: Job, now: number) {
  const end = Math.min(job.ended ?? now, job.workflow?.waitingSince ?? Infinity)
  return Math.max(0, Math.floor((end - job.started - (job.workflow?.waited ?? 0)) / 1000))
}
function Elapsed({ job }: { job: Job }) {
  const [now, tick] = useState(Date.now)
  const running = active(job) && !job.workflow?.waitingSince
  useEffect(() => {
    if (!running) return
    const clock = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(clock)
  }, [running])
  if (!active(job) && !job.ended) return null
  const seconds = elapsedSeconds(job, now)
  const format = (value: number) => String(value).padStart(2, '0')
  const hours = Math.floor(seconds / 3600)
  const budget = job.task.budgetMinutes
  const left = budget ? Math.max(0, Math.ceil(budget * 60) - seconds) : undefined
  return (
    <time title="任务耗时" className="elapsed">
      {hours ? hours + ':' : ''}
      {format(Math.floor(seconds / 60) % 60)}:{format(seconds % 60)}
      {active(job) && left !== undefined && (
        <span title="按执行时间估算；等待你确认时不计时。到期后不再开始新一轮。">
          {' · 余 ' + Math.floor(left / 60) + ':' + format(left % 60)}
        </span>
      )}
    </time>
  )
}

const imageStep = /示意图|生图|概念图|imagegen/i
const modelStep = /^Pi · .+ · \d+ 张图$/

let current: { id: string; event: RunProgress } | undefined
const listeners = new Set<() => void>()
const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
  }
}
// Keep transient output off disk and out of the (potentially large) thread
// index. Only the currently displayed response needs to render per chunk.
export function listenToModel() {
  return api.progress((id, event) => {
    current = event ? { id, event } : undefined
    for (const notify of listeners) notify()
  })
}

export function LiveReply({ job }: { job: Job }) {
  const event = useSyncExternalStore(subscribe, () => (current?.id === job.id ? current.event : undefined))
  const [now, setTime] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setTime(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const paused = job.workflow?.paused || job.workflow?.question || job.status === 'stopping'
  if (paused) return <Reply value={currentStep(job)} />
  if (event?.phase === 'replay') {
    const original = event.version === 'original'
    const text = original
      ? event.repeat
        ? '我在重跑原有操作，确认两次的结果是否一致。'
        : '我先玩一遍当前版本，记下改动前的表现。'
      : event.repeat
        ? '我重新打开了修改版，再做一遍相同的操作。'
        : '我在修改后的副本里试玩，检查结果和原来有哪些不同。'
    return (
      <div className="live-reply">
        <Reply value={text} />
        <div className="pulse-line row replay-line">
          <i />
          <span>
            {original ? '改前' : '改后'}
            {event.repeat ? '复测' : '回放'} · {event.completed} / {event.total} 步
          </span>
          {event.step && (
            <span className="last-frame" title={event.scene + ' · ' + event.step}>
              {event.scene} · {event.step}
            </span>
          )}
          <Elapsed job={job} />
        </div>
      </div>
    )
  }
  const idle = event ? Math.max(0, Math.floor((now - event.updated) / 1000)) : 0
  const message =
    event &&
    {
      waiting: '等待模型响应',
      thinking: '正在思考',
      generating:
        event.characters > 0 ? '已生成 ' + event.characters.toLocaleString() + ' 个字符' : '正在生成',
      skill: '正在查阅技能',
      reply: '正在回复',
    }[event.phase]
  return (
    <div className="live-reply">
      {event?.reply ? <Reply value={event.reply} /> : !job.task.chat && <Reply value={currentStep(job)} />}
      <div className="pulse-line row">
        <i />
        {message || (job.task.chat ? '正在准备回复' : '进行中')}
        <Elapsed job={job} />
        {event && idle >= 25 && (
          <small>
            已等待 {idle} 秒 · 连续 {event.idleSeconds} 秒无响应才会停止
          </small>
        )}
      </div>
    </div>
  )
}

function failure(job: Job, reason: string) {
  const retained = job.changes?.files.length
  const saved = job.task.chat
    ? ''
    : job.checkpoint
      ? retained
        ? '已有 ' + retained + ' 个文件的改动通过复测，可以从保存点继续。'
        : '保存点还是这次开始时的版本，没有新改动。'
      : '这次没有产生新版本。'
  if (/Timeout \d+ms exceeded|waiting for locator|locator\.(?:click|waitFor)|page\.goto/i.test(reason))
    return '回放时没有等到需要的画面或控件。请确认入口和操作顺序，必要时给加载动画多留一点时间。' + saved
  if (
    job.task.mode === 'pi' &&
    /operation was aborted due to timeout|模型.*(?:秒没有回应|响应超时)|timed out|TimeoutError/i.test(reason)
  ) {
    const experiment = job.workflow?.steps.findLast((s) => s.tool === 'experiment' && s.status === 'failed')
    const action = experiment ? '在「' + experiment.title + '」这一步，' : ''
    const old = /operation was aborted due to timeout/i.test(reason)
    const seconds = reason.match(/连续 (\d+) 秒没有回应/)?.[1]
    return (
      action +
      (old
        ? '旧版的单次请求超过了 ' + (job.task.timeout ?? 180) + ' 秒，被中断了。'
        : seconds
          ? '模型连续 ' + seconds + ' 秒没有回应，我停下了这次请求。'
          : '模型没有及时回应，这次请求已停止。') +
      saved +
      (job.workflow && old
        ? '\n\n可以点「从中断处继续」。现在只要模型还在输出，就不会因为这个时限被切断。'
        : job.task.chat
          ? '可以重试这条消息，或换个模型再问。'
          : '\n\n检查一下网络，也可以调整思考强度或等待时间后再试。')
    )
  }
  if (/未提交唯一有效|没有返回可用的结构化结果/.test(reason))
    return (
      '模型返回的内容没法用于这一步。' +
      saved +
      (job.task.chat ? '请重试这条消息。' : '可以换个支持工具调用的模型再试。')
    )
  if (/ENOSPC|disk full/i.test(reason))
    return '磁盘空间不够了。请先到设置里的「隐私与数据」查看占用并腾出空间。' + saved
  if (/EPERM|EACCES|EBUSY|access is denied/i.test(reason))
    return '文件被占用，或当前账号没有访问权限。请关闭正在使用它的程序，检查项目和输出目录后重试。' + saved
  if (/ENOENT|no such file or directory/i.test(reason))
    return '找不到运行需要的文件。请确认项目没有移动，入口和配置文件仍然存在。' + saved
  if (/空站点或可编辑路径无效|入口不存在|找不到入口/.test(reason))
    return '没有找到可用的游戏入口或指定文件。请选择含 index.html 的游戏目录，或在运行设置里指定入口文件。'
  if (/executable doesn.t exist|distribution .* is not found|找不到浏览器/i.test(reason))
    return '没有找到所选浏览器。可以在运行设置里切换到已安装的 Chrome 或 Edge。'
  return reason.replace(/^任务未完成：(?:Error: )?/, '').replace(/^(?:Error: )+/, '')
}

/** Keep the actual operation visible when Pi appends model metadata. */
export function currentStep(job: Job, result?: Result) {
  const last = job.logs.at(-1)
  if (job.answer && job.status === 'passed') return job.answer
  if (job.task.chat && job.status === 'running') return '正在回复…'
  if (
    job.status === 'running' &&
    !job.workflow?.question &&
    !job.workflow?.paused &&
    !job.workflow?.pauseRequested
  ) {
    const text =
      job.logs.findLast(
        (l) => !modelStep.test(l) && !/^(Skill · |思考强度 · |技能|模型调用 |输出：)/.test(l),
      ) ?? ''
    if (/^总结本次工作/.test(text)) return '我在核对实际改动和复测结果，整理这次的结论。'
    if (/^Agent · 根据任务/.test(text))
      return job.task.strategy === 'plan'
        ? '我先理清需求，看看哪些地方需要调查。这次只给方案。'
        : '我先看项目结构，找出和你这次要求有关的文件和操作。'
    if (/^自主试玩 · /.test(text)) return '我在确认可以怎么检查这款游戏。'
    if (/^自主定位 · /.test(text)) return '我找到了这次要改的文件，先核对一下原版的表现。'
    if (/^核对实测目标/.test(text)) return '我在核对原版读数，看看哪些地方还没达到你的要求。'
    if (/^新测试路线/.test(text)) return text
    if (/^先出设计稿 · /.test(text))
      return '我会先用「' + text.slice(7) + '」这帧实机画面做设计稿，再开始改游戏。'
    if (/^设计稿 · /.test(text)) return '我在根据实机安排画面重心、按钮和文字，先定下整屏的样子。'
    if (/^ImageGen · 等待确认/.test(text)) return '开始画设计稿前，需要你确认这次生图。'
    if (/^ImageGen · 设计稿去界面/.test(text))
      return '我在补全按钮和文字背后被挡住的场景，这样游戏可以单独绘制真实控件。'
    if (/^独立原画 · 检查/.test(text)) return '我在检查原画上有没有残留的按钮或文字，以及补画的地方是否自然。'
    if (/^ImageGen · 自动修正/.test(text)) return '第一张稿有些地方没法直接做进游戏，我在按检查结果修正。'
    if (/^ImageGen · /.test(text)) return '我在做整屏设计稿。出图后会核对原有操作和素材，再动手改游戏。'
    if (/^已锁定本轮设计参考|^独立插画 · 已/.test(text))
      return '设计稿已核对。我在把构图、字标和按钮细节做成可操作的游戏界面。'
    if (/^实机对稿 · /.test(text))
      return '我在对照设计稿检查实机，重点看按钮的造型和质感、文字层次、主视觉的大小和位置。'
    if (/^撤回：对稿返修/.test(text))
      return text.replace('撤回：对稿返修：', '这轮还没达到设计稿的效果，先不保留。要改的是：')
    if (/^准备实机版/.test(text)) return '原版已经跑过两遍。改好后我会重做相同的操作，留下前后画面。'
    if (/^第 .*轮 ·/.test(text)) {
      const title = job.workflow?.steps.findLast(
        (s) => s.status === 'running' && s.tool === 'experiment',
      )?.title
      const pass = Number(text.match(/\d+/)?.[0])
      return (
        (title ? '我正在处理「' + title + '」。' : '我在准备这次改动。') +
        (pass > 1 ? '这是第 ' + pass + ' 次尝试，' : '') +
        '改好后会用相同的操作复测。'
      )
    }
    if (/^诊断基线|^独立评审/.test(text)) return '我在检查改动前的游戏画面，确认哪些地方需要调整。'
    if (/^匿名画面/.test(text)) return '我在换个顺序对比两版画面，看看效果是否真的变好了。'
    if (/^复测候选/.test(text)) return '我在重新操作游戏，检查这次改动有没有影响原来的功能。'
    if (/^编辑预检/.test(text)) return '我发现这份改动还不能直接运行，正在对照原文件修正。还没写进游戏。'
    if (/^(模型连接中断|这一步内容过长|这一步缺少|模型长时间|操作未能复现)/.test(text)) return text
    if (/^建立基线/.test(text)) return '我在重复同一组操作，看看原版的表现是否稳定。'
    if (/^建立隔离/.test(text)) return '我在准备一个独立副本，先不动原项目。'
    if (/^(保留|采纳|撤回)：/.test(text))
      return text.replace(/^(保留|采纳)：/, '这轮改动通过了复测。').replace(/^撤回：/, '这轮没有保留。')
    if (text.startsWith('上次的返修稿')) return text
    if (/^目标试玩 · /.test(text)) return text.replace(/^目标试玩 · /, '正在试玩：')
    if (job.task.mode === 'init') return '我在打开游戏，识别首屏的按钮和可读取的状态。'
    if (job.task.mode === 'local')
      return job.task.config ? '正在按配置回放，逐项检查结果。' : '正在检查首屏按钮的大小和遮挡情况。'
  }
  if (job.status === 'running' && job.workflow) {
    const flow = job.workflow
    if (flow.question) return '需要你确认一个问题。'
    if (flow.paused) return '已暂停。可以发送新的引导，继续后再执行。'
    if (flow.pauseRequested) return '将在下一个安全点暂停…'
    const step = flow.steps.findLast((s) => s.status === 'running')
    if (step) return step.title
    const failed = flow.steps.findLast((s) => s.status === 'failed')
    if (failed && flow.steps.at(-1) === failed)
      return '刚才没能完成「' + failed.title + '」，我在核对原因和下一步。'
    if (!flow.steps.length) return '我先看看你的要求和项目里有哪些可用资料。'
    const prior = flow.steps.findLast((s) => s.status === 'done')
    if (prior) return '刚做完「' + prior.title + '」，我在核对结果。'
  }
  if (job.status === 'running')
    return (
      job.logs.findLast(
        (line) =>
          !modelStep.test(line) && !/^(Skill · |思考强度 · |输出：|可编辑范围 · |迭代上限 · )/.test(line),
      ) || '正在准备项目…'
    )
  if (job.status === 'stopping') return '正在停止任务…'
  if (job.status === 'stopped')
    return (
      job.outcome ||
      (job.checkpoint ? '已停止，保留已通过复测的版本。' : '已停止，本次未保留改动。') +
        '未执行的消息不会自动发送。'
    )
  if (job.status === 'failed') return failure(job, job.outcome || result?.reason || last || '任务未能完成。')
  if (job.task.mode === 'init')
    return '首屏截图和回放配置已经保存。可以直接运行本地检查，也可以先编辑配置，补上想测试的操作。'
  if (job.outcome) return job.outcome
  if (result?.reason) return result.reason
  const kept = job.logs.filter((line) => /^(保留|采纳)：/.test(line)).length
  const dropped = job.logs.filter((line) => line.startsWith('撤回：')).length
  return kept || dropped ? '保留 ' + kept + ' 轮，撤回 ' + dropped + ' 轮。' + (last ?? '') : last
}

export function Stages({ job }: { job: Job }) {
  const round = job.logs.findLast((l) => /^第 \d+ 轮 ·/.test(l))?.match(/\d+/)?.[0]
  const labels = [
    ['准备', /隔离快照|制定美术|探索|发现可见/],
    ['设计', /ImageGen|示意图|概念图|设计参考|独立插画|沿用风格卡/],
    ['基线', /建立基线|诊断基线|原版关键帧/],
    ['试改', /^第 \d+ 轮 ·|选择一个优先问题|整屏设计 ·/],
    ['复核', /双顺序|复测候选|^(保留|采纳|撤回)：/],
    ['总结', /总结本次工作/],
  ] as const
  const sequence = labels.filter(
    ([name]) =>
      (!['总结', '设计'].includes(name) || job.task.mode === 'pi') &&
      (job.task.rounds !== 0 || (name !== '试改' && name !== '复核')),
  )
  const seen = new Set<number>()
  let stage = 0
  for (const line of job.logs) {
    if (/^(Skill · |示意图 · .*不需要|示意图 · 已关闭)/.test(line)) continue
    const i = sequence.findIndex(([, re]) => re.test(line))
    if (i >= 0) {
      stage = i
      seen.add(i)
    }
  }
  return (
    <div className="run-stages" aria-label="当前进度">
      {sequence.map(([name], i) => (
        <span key={name} aria-current={i === stage ? 'step' : undefined} data-past={i < stage && seen.has(i)}>
          {name === '设计' && job.logs.some((l) => l.startsWith('沿用风格卡')) ? '复用设计' : name}
          {name === '试改' && round && ' ' + round + '/' + (job.task.rounds ?? 5)}
        </span>
      ))}
    </div>
  )
}

export function Activity({
  job,
  result,
  compare,
}: {
  job: Job
  result?: Result
  compare: (n: number) => void
}) {
  const log = useRef<HTMLOListElement>(null)
  const follow = useRef(true)
  const [open, expand] = useState(job.status === 'failed')
  const last = job.logs.at(-1)
  const skills = new Set(job.logs.filter((l) => l.startsWith('Skill · ')).map((l) => l.split(' · ')[1]))
  const options = job.logs
    .filter((line) => line.startsWith('技能参数 · '))
    .map((line) => line.slice('技能参数 · '.length))
  const image = job.logs.findLast((line) => imageStep.test(line) && !line.startsWith('Skill · '))
  const showImageLog = image && (!active(job) || image !== currentStep(job))
  const model = job.logs.findLast((line) => modelStep.test(line))?.split(' · ')[1]
  const thinking = job.logs.findLast((l) => l.startsWith('思考强度 · '))?.split(' · ')[1]
  const coverage = result?.coverage
  const attempts = result?.rounds.filter((r) => r.decision === 'rejected' || r.decision === 'accepted') ?? []
  const fixed = attempts.filter((r) => r.decision === 'accepted').length
  useEffect(() => {
    if (open && log.current && follow.current) log.current.scrollTop = log.current.scrollHeight
  }, [last, job.logs.length, open])
  return (
    <>
      <div className="run-facts">
        {!!model && (
          <span>
            <Cpu />
            {model.split('/').at(-1)}
            {thinking && ' · 思考 ' + thinking}
          </span>
        )}
        {coverage && (
          <span title="配置的操作链，不等同于完整通关">
            <ScanEye />
            {coverage.scenes} 个场景 · {coverage.steps} 步
            {coverage.clicks || coverage.keys
              ? ' · ' + coverage.clicks + ' 次点击 · ' + coverage.keys + ' 次按键'
              : coverage.focus
                ? ' · 仅观察与切换焦点'
                : ' · 仅观察'}
          </span>
        )}
        {coverage && (
          <span title={coverage.editable.join('、')}>
            <FileCode2 />
            {coverage.editable.length === 1
              ? '仅 ' + coverage.editable[0]
              : '可编辑 ' + coverage.editable.length + ' 个文件'}
          </span>
        )}
        {result?.artwork && (
          <span title={result.artwork}>
            <Image />
            已引用独立插画
          </span>
        )}
        {coverage && !job.forkRound && (job.task.rounds ?? 5) > coverage.patience && (
          <span title="可在重新设置 → 运行设置中调整">连续 {coverage.patience} 轮未通过会提前停止</span>
        )}
      </div>
      {!active(job) &&
        !job.forkRound &&
        !job.workflow?.readonly &&
        job.status === 'partial' &&
        result &&
        !fixed && (
          <p className="next-hint">
            {job.task.rounds === 0
              ? '本次只做评审。选择至少 1 轮再发送，才会尝试修改。'
              : attempts.length
                ? '保留版没有变化。' +
                  (attempts.some((r) => !r.forkBlock)
                    ? '可对照其他候选，从喜欢的版本开分支。'
                    : '候选未通过检查。展开文件改动查看原因。')
                : result.concept && !result.concept.accepted
                  ? '本次没有进入试改。可将示意图设为「不生成」，直接按实机继续。'
                  : '没有生成可用的试改。可调整编辑范围或改动幅度后继续。'}
            {attempts
              .filter((r) => !r.forkBlock)
              .map((r) => (
                <button
                  className="flat jump-candidate"
                  key={r.index}
                  onClick={() => compare(r.index)}
                  title={r.hypothesis}
                >
                  对照第 {r.index} 轮
                </button>
              ))}
          </p>
        )}
      {!active(job) && !!fixed && job.status === 'partial' && (
        <p className="retained-note">
          <CircleCheck />
          已保留 {fixed} 轮改动，后续迭代从这里开始。
        </p>
      )}
      <details className="activity" open={open} onToggle={(e) => expand(e.currentTarget.open)}>
        <summary>
          <Terminal />
          运行记录 · {job.logs.length}
          <Elapsed job={job} />
          <ChevronDown />
        </summary>
        <ol
          ref={log}
          onScroll={(e) => {
            const { scrollHeight, scrollTop, clientHeight } = e.currentTarget
            follow.current = scrollHeight - scrollTop - clientHeight < 16
          }}
        >
          {job.logs.map((line, index) => (
            <li key={index} className={index === job.logs.length - 1 && active(job) ? 'latest' : ''}>
              {line.startsWith('Skill · ') ? <Sparkles /> : imageStep.test(line) ? <Image /> : <i />}
              {line}
            </li>
          ))}
        </ol>
      </details>
      {!open && (skills.size > 0 || showImageLog || options.length > 0) && (
        <div className="trace-summary">
          {!!skills.size && (
            <small>
              <Sparkles />
              已读取 {Array.from(skills).join('、')}
            </small>
          )}
          {options.length > 0 && <small>{options.join(' · ')}</small>}
          {showImageLog && !result?.concept && (
            <small>
              <Image />
              {image}
            </small>
          )}
        </div>
      )}
    </>
  )
}

export function ConceptPreview({ job, concept }: { job: Job; concept: NonNullable<Result['concept']> }) {
  const [src, load] = useState<string | null>(null)
  const [open, expand] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    load(null)
    fail('')
    if (!concept.hasImage) return
    let cancelled = false
    api
      .concept(job.id)
      .then((value) => {
        if (cancelled) return
        if (value) load(value)
        else fail('示意图文件不可用')
      })
      .catch((e) => {
        if (!cancelled) fail(message(e))
      })
    return () => {
      cancelled = true
    }
  }, [job.id, concept.hasImage, concept.accepted, concept.reason])
  return (
    <div className="concept-preview">
      {src && (
        <button onClick={() => expand(true)} aria-label="放大示意图">
          <img
            src={src}
            alt="生成的整屏示意图"
            onError={() => {
              fail('示意图无法解码')
              load(null)
            }}
          />
          <Maximize2 />
        </button>
      )}
      <div>
        <h3>
          <Image />
          整屏设计稿 · {concept.accepted ? '仅供参考' : concept.hasImage ? '未通过' : '未生成'}
        </h3>
        <p>{concept.reason}</p>
        {error && <p role="alert">{error}</p>}
        {(concept.provider || concept.model) && (
          <small>{[concept.provider, concept.model].filter(Boolean).join(' / ')}</small>
        )}
      </div>
      {src && open && (
        <Dialog title="整屏示意图 · 非实机画面" close={() => expand(false)}>
          <img className="concept-zoom" src={src} alt="整屏示意图大图" />
        </Dialog>
      )}
    </div>
  )
}
