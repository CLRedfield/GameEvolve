import { requestLimit } from '../../src/messages.js'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  Copy,
  Pencil,
  Star,
  Undo2,
  ClipboardPaste,
  ChevronRight,
  GitBranch,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react'
import type { Preferences } from '../../src/desktop/preferences.js'
import type { ResumeOptions } from '../../src/desktop/thread.js'
import { controlsFor, controlsError, ModelControls, ArtReview } from './ModelControls.js'
import { selectedFields } from '../../src/model-controls.js'
import {
  active,
  api,
  limitPaste,
  Dialog,
  message,
  nameOf,
  Status,
  title,
  type Job,
  type Task,
} from './common.js'
import { Toolbar } from './Library.js'
import { Interview, type Control } from './Workflow.js'
import { playable, promptText, snapshotOf } from '../../src/routes.js'
import { TurnImages } from './References.js'
import { Reply } from './Reply.js'
import type { Manage } from './threads.js'
import { Guidance } from './Guidance.js'
import { Run } from './Run.js'
import { Consumption, currentStep, LiveReply } from './RunActivity.js'
import type { Draft, Thread, WriteDraft } from './threads.js'

const time = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

type Props = {
  onExport: (site: string) => void
  attach: (job: Job, draft: Draft) => void
  settings: () => void
  models: import('./common.js').Model[]
  thread: Thread
  manage: Manage
  notify: (value: string) => void
  focus?: string
  prefs: Preferences
  draft: Draft
  write: WriteDraft
  blocked: boolean
  created: (job: Job) => void
  show: (id: string) => void
  again: (draft: Task, from: string) => void
}

// The viewport alone scrolls. The editor, selection and pending queue edits
// live outside it and survive both manual continuations and automatic handoffs.
function useTranscript(selected: Job, historical: boolean) {
  const viewport = useRef<HTMLDivElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const current = useRef<HTMLElement>(null)
  const follow = useRef(true)
  const previous = useRef<{ id: string; historical: boolean }>(undefined)
  const running = active(selected)
  const [away, setAway] = useState(false)
  const bottom = () => {
    const node = viewport.current!
    follow.current = true
    node.scrollTop = node.scrollHeight
    setAway(false)
  }
  const measure = () => {
    const node = viewport.current!
    const reading = node.scrollHeight - node.clientHeight - node.scrollTop > 40
    follow.current = !reading
    setAway(reading)
  }
  const present = () => {
    if (!viewport.current || !current.current) return
    if (current.current.dataset.active === 'true') return bottom()
    viewport.current.scrollTop = Math.max(0, current.current.offsetTop - 12)
    measure()
  }
  useLayoutEffect(() => {
    // Manual navigation and sends always reveal the new turn. A background
    // queue transfer should not interrupt someone reading further up.
    if (previous.current?.id !== selected.id || previous.current.historical !== historical) {
      if (historical || previous.current?.historical !== historical || follow.current) present()
    } else if (!running && !historical && follow.current) bottom()
    previous.current = { id: selected.id, historical }
  }, [selected.id, historical, running])
  useLayoutEffect(() => {
    const observer = new ResizeObserver((entries) => {
      // Stick with the latest message when the composer grows, not when a
      // reader intentionally opens a replay, diff or long activity trace.
      const resized = entries.some((entry) => entry.target === viewport.current)
      if ((running || resized) && follow.current && !historical) bottom()
      else measure()
    })
    observer.observe(viewport.current!)
    observer.observe(transcript.current!)
    return () => observer.disconnect()
  }, [historical, running])
  return { viewport, transcript, current, bottom, measure, away, present }
}

function prompt(job: Job) {
  if (job.forkRound) return '从第 ' + job.forkRound + ' 轮候选开分支'
  if (job.task.chat || job.parent) {
    if (job.task.feedback) return job.task.feedback
    if (!job.task.goal) return { init: '生成本地配置', local: '继续本地检查', pi: '继续迭代' }[job.task.mode]
  }
  return [title(job), job.task.feedback].filter(Boolean).join('\n')
}

function UserMessage({ job, previous, text }: { job: Job; previous?: Job; text: string }) {
  const [expanded, expand] = useState(false)
  if (job.producer) {
    const { plan, index } = job.producer
    return (
      <p className="run-feedback">
        制作 {index + 1} / {plan.steps.length + 1} · {plan.steps[index]?.instruction ?? '独立复测与交付'}
      </p>
    )
  }
  if (job.resumed) {
    const answer = job.workflow?.answers.at(-1)
    const label =
      answer && answer.question.id === previous?.workflow?.question?.id
        ? answer.answer
        : previous?.checkpoint
          ? '从上次的保存点继续'
          : '继续上次的任务'
    return (
      <p className="run-feedback" title={text}>
        {label}
      </p>
    )
  }
  const preview = Array.from(text.slice(0, 240)).slice(0, 120).join('').split('\n').slice(0, 4).join('\n')
  const long = preview.length < text.length
  return (
    <p className="run-feedback">
      {long && !expanded ? preview + '…' : text}
      {long && (
        <button className="flat expand-message" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {expanded ? '收起消息' : '展开完整消息 · ' + text.length + ' 字'}
        </button>
      )}
    </p>
  )
}

function ResumeSettings({
  job,
  models,
  prefs,
  close,
  submit,
  busy,
  settings,
}: Pick<Props, 'models' | 'prefs' | 'settings'> & {
  job: Job
  close: () => void
  busy: boolean
  submit: (options: ResumeOptions) => Promise<boolean>
}) {
  const slow =
    job.status === 'failed' &&
    ['high', 'xhigh', 'max'].includes(job.task.thinking ?? 'auto') &&
    /operation was aborted due to timeout|模型.*(?:没有回应|响应超时)|timed out|TimeoutError/i.test(
      job.outcome || job.logs.at(-1) || '',
    )
  const [controls, set] = useState(() => ({
    ...controlsFor(job.task, prefs, models, true),
    ...(slow && { thinking: 'auto' as const }),
  }))
  const [timeout, wait] = useState(String(Math.max(job.task.timeout ?? 0, prefs.timeout)))
  const [budget, limit] = useState(String(job.task.budgetMinutes ?? ''))
  const canSkipImage =
    !job.task.chat && job.task.rounds !== 0 && controls.imageMode !== 'off' && job.task.strategy !== 'plan'
  const [skipImage, skip] = useState(slow && controls.imageMode === 'auto')
  const textChat = !!job.task.chat && !job.references?.length
  const error = controlsError(controls, models, textChat)
  return (
    <Dialog title={job.task.chat ? '调整后重试' : '调整后继续'} close={close}>
      <div className="form">
        <p>
          {job.task.chat
            ? job.references?.length
              ? '重新发送原问题和参考图。'
              : '重新发送原问题。'
            : job.checkpoint
              ? '从上次保存的版本继续。'
              : '沿用原来的项目和已确认的回答。'}
          不改变默认设置和文件权限。
        </p>
        {slow && <p>上次在高强度思考时超时了，这里先选了「自动」。模型不变，你也可以切回原档位。</p>}
        <ModelControls
          textChat={textChat}
          models={models}
          value={controls}
          set={set}
          connect={() => {
            close()
            settings()
          }}
        />
        {!job.task.chat && job.task.rounds !== 0 && (
          <ArtReview
            value={controls.visualReview ?? prefs.visualReview}
            direct={prefs.writeMode === 'direct'}
            set={(visualReview) => set({ ...controls, visualReview })}
          />
        )}
        {error && (
          <p className="form-problem" role="alert">
            {error}
          </p>
        )}
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault()
            const { selectedModel, thinking, subscriptionOnly } = controls
            if (
              !busy &&
              !error &&
              (await submit({
                selectedModel,
                thinking,
                subscriptionOnly,
                ...(!job.task.chat && { visualReview: controls.visualReview }),
                ...(canSkipImage && skipImage && { skipImage: true as const }),
                timeout: Number(timeout),
                budgetMinutes: budget ? Number(budget) : null,
              }))
            )
              close()
          }}
        >
          {canSkipImage && (
            <label>
              本次不生成示意图，直接看实机效果
              <input type="checkbox" checked={skipImage} onChange={(event) => skip(event.target.checked)} />
            </label>
          )}
          <label>
            等待模型回应（秒）
            <input
              type="number"
              min="1"
              max="3600"
              required
              value={timeout}
              onChange={(e) => wait(e.target.value)}
            />
          </label>
          <label>
            这次最多运行（分钟）
            <input
              type="number"
              min="1"
              max="1440"
              placeholder="不限"
              value={budget}
              onChange={(e) => limit(e.target.value)}
            />
          </label>
          <small>收到新内容就重新计时。高强度思考时，首次回应可以等得更久。</small>
          <div className="row">
            <div className="grow" />
            <button type="button" className="flat" onClick={close}>
              取消
            </button>
            <button className="primary" disabled={busy || !!error}>
              {job.task.chat ? '重新发送' : '继续任务'}
            </button>
          </div>
        </form>
      </div>
    </Dialog>
  )
}

export function Conversation({
  onExport,
  attach,
  settings,
  thread,
  manage,
  notify,
  focus,
  prefs,
  draft,
  write,
  blocked,
  created,
  show,
  again,
  models,
}: Props) {
  const { turns, latest } = thread
  const selected = turns.find((turn) => turn.id === focus) ?? latest
  const historical = selected !== latest
  const target = selected
  const [edit, editing] = useState<{ id: string; goal?: string; feedback?: string }>()
  const [mark, marking] = useState<{ id: string; text: string }>()
  const [pending, setPending] = useState(false)
  const unavailable = blocked || active(latest) || pending
  const copy = async (text: string) => {
    await api.copy(text)
    notify('已复制')
  }
  const retry = async (job: Job, patch?: { goal?: string; feedback?: string }, options?: ResumeOptions) => {
    if (unavailable) return false
    setPending(true)
    try {
      const next = await api.retry(job.id, patch, options)
      if (next) {
        editing(undefined)
        created(next)
        requestAnimationFrame(scroll.present)
      }
      return !!next
    } catch (e) {
      adjust(false)
      notify(message(e))
      return false
    } finally {
      setPending(false)
    }
  }
  const [adjusting, adjust] = useState(false)
  const control = async (command: Parameters<Control>[0], options?: ResumeOptions) => {
    if (pending || blocked || edit || prefs.localOnly || (historical && active(latest))) return false
    setPending(true)
    try {
      const next = await api.control(selected.id, command, options)
      if (!next) return false
      if (next.id !== selected.id) {
        created(next)
        requestAnimationFrame(scroll.present)
      }
      return true
    } catch (e) {
      adjust(false)
      notify(message(e))
      return false
    } finally {
      setPending(false)
    }
  }
  const input = useRef<HTMLTextAreaElement>(null)
  const scroll = useTranscript(selected, historical)
  const [viewed, view] = useState<{ job: string; round?: number }>()
  useLayoutEffect(() => {
    view(undefined)
    adjust(false)
    editing((prior) => (prior?.id === selected.id ? prior : undefined))
  }, [selected.id])
  const reuse = (text: string) => {
    const next = [draft.text.trim(), text.trim()].filter(Boolean).join('\n')
    if (next.length > (input.current?.maxLength ?? requestLimit)) return false
    write({ text: next })
    requestAnimationFrame(() => input.current?.focus())
    return true
  }
  const configure = (job: Job) => {
    const retained = playable(job) || (job.task.mode === 'init' && job.status === 'passed')
    again(
      {
        ...job.task,
        ...snapshotOf(job),
        goal: retained ? draft.text.trim() || undefined : job.task.goal,
        feedback: retained ? undefined : draft.text.trim() || job.task.feedback,
        mode:
          retained && job.task.mode === 'init'
            ? 'local'
            : prefs.localOnly && job.task.mode === 'pi'
              ? retained || job.task.config
                ? 'local'
                : 'init'
              : job.task.mode,
        rounds: draft.rounds ?? prefs.rounds,
        strategy: draft.strategy,
        playMode: draft.controls?.playMode,
        design: draft.design,
        preferences: draft.preferences,
        entryGrant: undefined,
        stopAfter: undefined,
        ...(draft.controls && {
          ...selectedFields(draft.controls.selectedModel),
          subscriptionOnly: draft.controls.subscriptionOnly,
          thinking: draft.controls.thinking,
          visualReview: draft.controls.visualReview,
        }),
        skillOptions: draft.skillOptions ?? prefs.skillOptions,
        imageMode: prefs.imageMode === 'off' ? 'off' : (draft.controls?.imageMode ?? prefs.imageMode),
      },
      job.id,
    )
  }

  return (
    <section className="conversation appear" aria-label="项目会话">
      <Toolbar
        created={created}
        reuse={reuse}
        thread={thread}
        selected={selected}
        manage={manage}
        draft={draft}
        write={write}
        show={show}
        models={models}
        prefs={prefs}
      />
      {adjusting && (
        <ResumeSettings
          job={selected}
          busy={unavailable || prefs.localOnly}
          models={models}
          prefs={prefs}
          settings={settings}
          close={() => adjust(false)}
          submit={(options) =>
            selected.task.chat ? retry(selected, undefined, options) : control({ kind: 'resume' }, options)
          }
        />
      )}
      {mark && (
        <Dialog title="收藏版本" close={() => marking(undefined)}>
          <form
            className="form"
            onSubmit={async (e) => {
              e.preventDefault()
              await manage({ kind: 'mark', ...mark })
              marking(undefined)
            }}
          >
            <label className="stack">
              版本名称
              <input
                autoFocus
                maxLength={100}
                value={mark.text}
                onChange={(e) => marking({ ...mark, text: e.target.value })}
              />
            </label>
            <div className="row">
              {thread.book.marks[mark.id] && (
                <button
                  className="flat"
                  type="button"
                  onClick={async () => {
                    await manage({ kind: 'mark', id: mark.id, text: '' })
                    marking(undefined)
                  }}
                >
                  取消收藏
                </button>
              )}
              <div className="grow" />
              <button className="primary" disabled={!mark.text.trim()}>
                保存
              </button>
            </div>
          </form>
        </Dialog>
      )}
      <div className="transcript" ref={scroll.viewport} onScroll={scroll.measure}>
        <div className="sheet run" ref={scroll.transcript}>
          {turns.map((job, index) => {
            const open = job === selected
            const branch =
              job.parent &&
              (job.forkRound || job.parent !== turns[index - 1]?.id) &&
              turns.find((turn) => turn.id === job.parent)
            const count = job.changes?.files.length ?? 0
            const missed = job.messages?.filter((note) => note.state === 'unused').length ?? 0
            const raw = promptText(job)
            const saved = thread.book.marks[job.id]
            const text = currentStep(job)
            const old = turns.length - index - 1
            const busy = unavailable || !!edit
            const interrupted =
              open && !job.forkRound && !job.producer && (job.status === 'failed' || job.status === 'stopped')
            const startEdit = () => {
              if (!open) show(job.id)
              editing({ id: job.id, goal: job.task.goal, feedback: job.task.feedback })
            }
            return (
              <article
                key={job.id}
                data-active={active(job)}
                ref={open ? scroll.current : null}
                aria-label={'第 ' + (index + 1) + ' 次对话'}
              >
                {edit?.id === job.id ? (
                  <form
                    className="form inline-edit"
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && !pending) editing(undefined)
                    }}
                    onSubmit={(e) => {
                      e.preventDefault()
                      void retry(job, { goal: edit.goal, feedback: edit.feedback })
                    }}
                  >
                    {!!job.references?.length && <TurnImages job={job} />}
                    {edit.goal !== undefined && (
                      <textarea
                        aria-label="编辑目标"
                        autoFocus
                        value={edit.goal}
                        maxLength={requestLimit}
                        onPaste={limitPaste(notify)}
                        disabled={pending}
                        onChange={(e) => editing({ ...edit, goal: e.target.value })}
                      />
                    )}
                    {edit.feedback !== undefined && (
                      <textarea
                        aria-label="编辑提示词"
                        autoFocus={!edit.goal}
                        value={edit.feedback}
                        maxLength={requestLimit}
                        onPaste={limitPaste(notify)}
                        disabled={pending}
                        onChange={(e) => editing({ ...edit, feedback: e.target.value })}
                      />
                    )}
                    <div className="row wrap">
                      <small>
                        从本条之前重跑{old ? '，替换后续 ' + old + ' 条消息' : ''}。可恢复旧路线。
                      </small>
                      <div className="grow" />
                      <button
                        className="flat"
                        disabled={pending}
                        type="button"
                        onClick={() => editing(undefined)}
                      >
                        取消
                      </button>
                      <button
                        className="primary"
                        disabled={unavailable || !(edit.goal?.trim() || edit.feedback?.trim())}
                      >
                        保存并重跑
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="message-box">
                    {!job.resumed && !!job.references?.length && <TurnImages job={job} />}
                    <UserMessage job={job} previous={turns[index - 1]} text={raw || prompt(job)} />
                    <div className="turn-tools row">
                      <button className="icon" title="复制提示词" onClick={() => copy(raw || prompt(job))}>
                        <Copy />
                      </button>
                      <button
                        className="icon"
                        title="复制到输入框"
                        onClick={() => {
                          if (!reuse(raw || prompt(job))) notify('输入框剩余字数不足，请先缩短草稿。')
                        }}
                      >
                        <ClipboardPaste />
                      </button>
                      {!job.forkRound && !job.producer && raw && (
                        <button className="icon" title="编辑提示词" disabled={busy} onClick={startEdit}>
                          <Pencil />
                        </button>
                      )}
                      {!job.forkRound && !job.producer && (
                        <button
                          className="icon"
                          title="从原输入重新运行"
                          disabled={busy}
                          onClick={() => retry(job)}
                        >
                          <RotateCcw />
                        </button>
                      )}
                      <button
                        className="icon"
                        title="从此处分支"
                        disabled={busy}
                        onClick={() => manage({ kind: 'fork', id: job.id })}
                      >
                        <GitBranch />
                      </button>
                      {!!old && (
                        <button
                          className="icon"
                          title="回退到此处（可恢复）"
                          disabled={busy}
                          onClick={() => manage({ kind: 'rewind', id: job.id })}
                        >
                          <Undo2 />
                        </button>
                      )}
                    </div>
                  </div>
                )}
                <div className="row running">
                  <Status job={job} />
                  <strong>
                    {job.task.chat && (job.status === 'passed' || job.status === 'running')
                      ? 'GameEvolve'
                      : nameOf(job)}
                  </strong>
                  {!job.task.chat && job.task.mode !== 'pi' && (
                    <span>{job.task.mode === 'init' ? '生成配置' : '本地检查'}</span>
                  )}
                  <time title={new Date(job.started).toLocaleString('zh-CN')}>
                    {time.format(job.started)}
                  </time>
                  {branch && (
                    <button className="flat" title={prompt(branch)} onClick={() => show(branch.id)}>
                      <GitBranch />
                      来源 #{turns.indexOf(branch) + 1}
                    </button>
                  )}
                  <div className="grow" />
                  {!active(job) && text && (
                    <button className="icon compact-action" title="复制回复" onClick={() => copy(text)}>
                      <Copy />
                    </button>
                  )}
                  {!active(job) && (
                    <button
                      className="flat compact-action marked"
                      title={saved ? '编辑版本名称或取消收藏' : '命名并收藏版本'}
                      onClick={() => marking({ id: job.id, text: saved || '版本 ' + (index + 1) })}
                    >
                      <Star fill={saved ? 'currentColor' : 'none'} />
                      {saved && <span>{saved}</span>}
                    </button>
                  )}
                  {!open ? (
                    <button className="flat" onClick={() => show(job.id)}>
                      {missed > 0
                        ? missed + ' 条未送达'
                        : job.delivery && ['applied', 'applying', 'restoring'].includes(job.delivery.state)
                          ? job.delivery.state === 'applied'
                            ? '查看或撤销采纳'
                            : '查看恢复方式'
                          : count > 0
                            ? '本次编辑 ' + count + ' 个文件'
                            : job.task.chat
                              ? '从这里继续'
                              : '查看详情'}
                      <ChevronRight />
                    </button>
                  ) : (
                    !active(job) &&
                    !job.task.chat && (
                      <button className="flat" onClick={() => configure(job)}>
                        <SlidersHorizontal />
                        重新设置
                      </button>
                    )
                  )}
                </div>
                {open && !job.task.chat ? (
                  <Run
                    onExport={onExport}
                    job={
                      job.messages
                        ? {
                            ...job,
                            messages: job.messages.filter(
                              (m) => !m.child || m.child === turns[index + 1]?.id,
                            ),
                          }
                        : job
                    }
                    show={show}
                    control={control}
                    controlling={pending || blocked || !!edit || prefs.localOnly}
                    reuse={reuse}
                    created={created}
                    viewing={(round) => view({ job: job.id, round })}
                    blocked={busy}
                  />
                ) : active(job) ? (
                  <LiveReply job={job} />
                ) : (
                  <Reply value={text} />
                )}
                {open && <Consumption job={job} />}
                {open &&
                  ((job.status === 'passed' && job.workflow?.readonly && job.workflow.strategy === 'plan') ||
                    (job.status === 'partial' &&
                      job.task.create &&
                      job.workflow?.production &&
                      !job.forkRound)) &&
                  !prefs.localOnly && (
                    <button
                      className="subtle retry"
                      title="切换到智能判断并填入执行要求，不会自动发送"
                      disabled={busy}
                      onClick={() => {
                        if (
                          !reuse(
                            job.task.create
                              ? '请沿用制作计划，继续未完成的内容并逐项试玩验收。'
                              : '请按刚才的方案实施，并验证改动。',
                          )
                        )
                          return notify('输入框剩余字数不足，请先缩短草稿。')
                        write({
                          mode: 'pi',
                          create: !!job.task.create,
                          strategy: 'auto',
                          rounds: (draft.rounds ?? prefs.rounds) === 0 ? 1 : draft.rounds,
                        })
                      }}
                    >
                      {job.status === 'partial' ? '继续未完成阶段' : '按方案继续'}
                    </button>
                  )}
                {interrupted && job.workflow?.question && (
                  <Interview
                    question={job.workflow.question}
                    job={job}
                    control={control}
                    disabled={busy || prefs.localOnly}
                    draft={draft}
                    write={write}
                  />
                )}
                {interrupted && (
                  <div className="row wrap">
                    {job.workflow && !job.workflow.question && (
                      <button
                        className="primary retry"
                        disabled={busy || prefs.localOnly}
                        aria-label="从中断处继续"
                        title="保留已有回答和进度，重新核对保存点和未完成的任务"
                        onClick={() => control({ kind: 'resume' })}
                      >
                        从中断处继续
                      </button>
                    )}
                    {(job.workflow || job.task.chat) && (
                      <button
                        className="flat retry"
                        title="更换模型、思考强度或时间限制后恢复"
                        onClick={() => adjust(true)}
                        disabled={busy || prefs.localOnly}
                      >
                        <SlidersHorizontal />
                        {job.task.chat ? '调整后重试' : '调整后继续'}
                      </button>
                    )}
                    <button
                      className="flat retry"
                      onClick={() => retry(job)}
                      disabled={busy || (job.task.mode === 'pi' && prefs.localOnly)}
                    >
                      <RotateCcw />
                      {job.workflow ? '从头重试' : '重试此消息'}
                    </button>
                  </div>
                )}
              </article>
            )
          })}
        </div>
      </div>
      <div className="sheet conversation-footer">
        {!active(latest) && viewed?.job === selected.id && viewed.round !== undefined && (
          <div className="comparison-note">
            正在对照{viewed.round ? '第 ' + viewed.round + ' 轮' : '本次输入'}。直接发送仍从保留版继续。
          </div>
        )}
        {historical ? (
          <div className="row reviewing">
            {active(latest)
              ? '正在查看历史消息，返回运行任务后才能发送'
              : '从第 ' + (turns.indexOf(selected) + 1) + ' 条继续将自动开分支'}
            <button className="flat" onClick={() => show(latest.id)}>
              返回最新 <ArrowDown />
            </button>
          </div>
        ) : (
          <div className="send-to">
            {scroll.away && (
              <button
                className="icon to-bottom"
                aria-label="滚动到底部"
                title="滚动到底部"
                onClick={scroll.bottom}
              >
                <ArrowDown />
              </button>
            )}
            {thread.book.marks[selected.id] && '已收藏 · ' + thread.book.marks[selected.id]}
          </div>
        )}
        <Guidance
          attach={() => attach(target, draft)}
          settings={settings}
          models={models}
          job={target}
          control={control}
          prefs={prefs}
          draft={draft}
          write={write}
          reuse={reuse}
          input={input}
          blocked={blocked || pending || !!edit || (historical && active(latest))}
          created={(child) => {
            created(child)
            requestAnimationFrame(scroll.present)
          }}
        />
      </div>
    </section>
  )
}
