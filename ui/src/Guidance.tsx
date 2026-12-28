import { useStudio } from './Studio.js'
import { useEffect, useState, type RefObject } from 'react'
import {
  ArrowUp,
  Gamepad2,
  FolderPlus,
  Plus,
  ArrowUpRight,
  ArrowUpToLine,
  SlidersHorizontal,
  ChevronDown,
  CornerDownLeft,
  ListEnd,
  LoaderCircle,
  Pencil,
  Pin,
  Send,
  Square,
  X,
} from 'lucide-react'
import { active, api, Dialog, message, limitPaste, type Job, type Model } from './common.js'
import { Interview, PauseTask, type Control } from './Workflow.js'
import {
  ModePicker,
  ModelControls,
  PlayControl,
  Strategy,
  strategyName,
  controlsFor,
  controlsError,
  selectable,
  ImageMode,
  ArtReview,
} from './ModelControls.js'
import { creating, snapshotOf } from '../../src/routes.js'
import { thinkingLabels } from '../../src/model-controls.js'
import type { Preferences } from '../../src/desktop/preferences.js'
import './guidance.css'
import { requestLimit, steeringLimit } from '../../src/messages.js'
import { useImages, forgetImages, moveImages } from './References.js'
import { useSkillMentions } from './SkillMentions.js'
import { SkillControls } from './SkillControls.js'
import type { Draft, WriteDraft } from './threads.js'

type Note = NonNullable<Job['messages']>[number]
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })

export function Receipts({
  job,
  show,
  reuse,
}: {
  job: Job
  show: (id: string) => void
  reuse: (text: string) => boolean
}) {
  const [full, warn] = useState(false)
  const history = job.messages?.filter((note) => note.state !== 'pending' || !active(job))
  if (!history?.length) return null
  return (
    <div className="receipts" aria-label="途中消息" aria-live="polite">
      {history.map(({ id, text, created, state, child, stage }) => (
        <div key={id}>
          <p>{text}</p>
          <div className="row wrap">
            <time>{time.format(created)}</time>
            {state === 'applied' ? (
              <span>已引导{stage ? ' · ' + stage : ''}</span>
            ) : state === 'sent' ? (
              child ? (
                <button onClick={() => show(child)}>
                  查看续跑任务 <ArrowUpRight />
                </button>
              ) : (
                '已送达续跑任务'
              )
            ) : (
              <>
                <span>未送达{stage ? ' · ' + stage : ''}</span>
                <button onClick={() => warn(!reuse(text))}>
                  转入草稿 <CornerDownLeft />
                </button>
              </>
            )}
          </div>
        </div>
      ))}
      {full && <p role="alert">草稿字数不足，请先精简草稿，再转入这条消息。</p>}
    </div>
  )
}

type Props = {
  attach: () => void
  settings: () => void
  job: Job
  models: Model[]
  prefs: Preferences
  draft: Draft
  write: WriteDraft
  reuse: (text: string) => boolean
  input: RefObject<HTMLTextAreaElement | null>
  control: Control
  blocked: boolean
  created: (job: Job) => void
}

// The same textarea handles all states. A queued child can replace its parent
// during a keystroke or an IPC call, so clear only a confirmed, unchanged draft.
export function Guidance({
  attach,
  settings,
  job,
  prefs,
  models,
  draft,
  write,
  reuse,
  input,
  blocked,
  created,
  control,
}: Props) {
  const studio = useStudio()
  const [options, toggle] = useState(false)
  const live = active(job)
  const maxLength = live ? steeringLimit : requestLimit
  const accepts = live && job.task.mode === 'pi' && !job.task.chat && !job.forkRound && !job.producer
  const running = job.status === 'running'
  const create = !prefs.localOnly && (draft.create ?? creating(job))
  const detached = !job.task.site && !job.task.create && !create
  const mode = detached
    ? 'chat'
    : prefs.localOnly
      ? 'local'
      : (draft.mode ??
        (job.task.chat ? 'chat' : job.task.mode === 'local' || job.task.mode === 'init' ? 'local' : 'pi'))
  const planning = draft.strategy === 'plan'
  const question = running && accepts ? job.workflow?.question : undefined
  const skillOptions = draft.skillOptions ?? prefs.skillOptions
  const [entryGrant, approveEntry] = useState<string>()
  const rounds = draft.rounds ?? prefs.rounds
  useEffect(() => approveEntry(undefined), [job.id])
  const mentions = useSkillMentions(
    input,
    draft.text,
    (text) => write({ text }),
    accepts
      ? {
          ...prefs,
          uiSkill: job.task.uiSkill ?? prefs.uiSkill,
          feedbackSkill: job.task.feedbackSkill ?? prefs.feedbackSkill,
          vfxSkill: job.task.vfxSkill ?? prefs.vfxSkill,
          extraSkills: job.task.extraSkills ?? prefs.extraSkills,
        }
      : prefs,
  )
  const [editing, edit] = useState<Note>()
  const [error, fail] = useState('')
  const [busy, lock] = useState(false)
  const attachments = useImages(!live && mode !== 'local' && !prefs.localOnly, job.id, busy || blocked)
  const textChat = !live && mode === 'chat' && !attachments.pending
  const [kind, choose] = useState<Note['kind']>('steer')
  const [collapsed, collapse] = useState(false)
  const pending = (job.messages ?? []).filter((note) => note.state === 'pending')
  const steer = pending.filter((note) => note.kind === 'steer')
  const queue = pending.filter((note) => note.kind === 'followup')
  const finishing = job.logs.some((line) => line.startsWith('总结本次工作'))
  const allowQueue = job.task.rounds !== 0
  const queued = allowQueue && (finishing || kind === 'followup')
  const inherited = { ...controlsFor(job.task, prefs, models, true), imageMode: prefs.imageMode }
  const controls = draft.controls ?? inherited
  const queueOff = prefs.imageMode === 'off'
  const queueControls = queueOff || planning ? { ...controls, imageMode: 'off' as const } : controls
  const editingControls = editing?.controls ?? inherited
  const stale = !running || !pending.some((note) => note.id === editing?.id)
  const key = prefs.submitKey === 'ctrl' ? 'Ctrl+Enter' : 'Enter'
  const text = draft.text.trim()
  const playControl = ((!live && mode === 'pi') || (accepts && queued)) && (
    <PlayControl
      value={controls.playMode}
      request={text}
      disabled={busy}
      compact={!options}
      set={(playMode) => write({ controls: { ...controls, playMode } })}
    />
  )
  const canMention = (accepts && running) || (!live && mode === 'pi')
  const configured = !!snapshotOf(job).config
  const canRepeat =
    !live &&
    (mode === 'local' || (mode === 'pi' && configured && job.status !== 'failed' && job.status !== 'stopped'))
  const repeat = canRepeat && !text
  const disabled =
    attachments.loading ||
    (detached && prefs.localOnly) ||
    busy ||
    blocked ||
    (live && finishing && !queued) ||
    (live && !(accepts && running)) ||
    (!text && !canRepeat)
  const delivery = live ? (queued ? 'followup' : 'steer') : mode
  const label = {
    followup: '加入队列',
    steer: '发送引导',
    pi: planning ? '制定计划' : !rounds ? '仅评审' : create ? '继续制作' : repeat ? '按配置继续' : '继续迭代',
    chat: '发送问题',
    local: '开始本地检查',
  }[delivery]
  const placeholder = () => {
    if (detached && prefs.localOnly) return '当前仅本地运行。请选择项目，或在设置中启用在线模型。'
    if (blocked) return '当前不能发送，可以先写草稿…'
    if (job.producer)
      return live
        ? '计划运行中 · 不会排队发送，请在制作人中管理阶段…'
        : '普通消息将开新分支，制作计划在「项目工作台 → 制作人」中继续…'
    if (live && finishing)
      return queued ? '正在总结，发出的消息会加入下一次迭代…' : '正在总结，结束后可继续发送…'
    if (live && !running) return '正在停止，可以先写下一条消息…'
    if (live && !accepts) return '任务结束后即可发送…'
    return {
      followup: '本次完成后，自动从最新版本依次续跑…',
      steer: '补充要求，或告诉我哪里需要调整…',
      pi: planning
        ? '描述想调查的问题，只出方案，不修改游戏…'
        : !rounds
          ? '告诉我重点看哪里，只评审，不修改…'
          : '继续提问或描述想要的变化，输入 $ 选择技能…',
      chat: '接着聊，不读取项目或运行游戏…',
      local: prefs.localOnly
        ? '可添加本地备注，不会发送给模型…'
        : '可添加本地备注。想让助手改游戏，请切换到「自动」…',
    }[delivery]
  }
  const perform = async (fn: () => Promise<boolean>) => {
    if (busy) return
    fail('')
    lock(true)
    try {
      if (!(await fn())) return
      edit(undefined)
    } catch (e) {
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  const submit = async () => {
    if (disabled || editing) return
    if (draft.text.length > maxLength)
      return fail('当前任务的引导和排队消息最多 ' + maxLength + ' 字。也可以等任务结束后再发。')
    if (!live && mode !== 'local' && studio.compose(text, detached ? undefined : job)) return
    if (!live && mode !== 'local' && !models.some(selectable)) return settings()
    await perform(async () => {
      if (!planning && !live && mode === 'pi' && draft.design === 'reset' && !rounds)
        throw Error('重新定稿需要至少 1 轮，请调整轮数，或在项目设计中撤销待应用设置。')
      if (live ? queued : mode !== 'local') {
        const invalid = controlsError(controls, models, textChat)
        if (invalid) throw Error(invalid)
      }
      if (live) {
        if (
          !(await api.post(
            job.id,
            text,
            queued ? 'followup' : 'steer',
            queued ? skillOptions : undefined,
            queued ? queueControls : undefined,
            queued ? Math.max(1, rounds) : undefined,
            queued ? draft.strategy : undefined,
          ))
        )
          return false
        collapse(false)
      } else {
        const next = await api.continueThread(
          job.id,
          text,
          {
            chat: mode === 'chat',
            create: mode === 'pi' && create,
            mode: mode === 'local' ? 'local' : 'pi',
            skillOptions: mode === 'pi' ? skillOptions : undefined,
            rounds: mode === 'pi' ? rounds : undefined,
            entryGrant: mode === 'pi' && !planning && rounds > 0 ? entryGrant : undefined,
            strategy: mode === 'pi' ? draft.strategy : undefined,
            controls:
              mode === 'local'
                ? undefined
                : mode === 'pi' && (planning || !rounds)
                  ? { ...controls, imageMode: 'off' }
                  : controls,
            design: mode === 'pi' && !planning ? draft.design : undefined,
            preferences: mode === 'pi' ? draft.preferences : undefined,
          },
          attachments.images,
        )
        if (!next) return false
        if (mode === 'local') moveImages(job.id, next.id)
        else forgetImages(job.id)
        created(next)
      }
      write(
        {
          text: '',
          create: undefined,
          ...((!live || queued) &&
            draft.fixed &&
            controls.playMode && {
              controls: { ...controls, playMode: undefined },
            }),
          ...(!live && mode === 'pi' && !planning ? { preferences: undefined, design: undefined } : {}),
          ...((!live || queued) && !draft.fixed
            ? { strategy: undefined, controls: undefined, rounds: undefined, skillOptions: undefined }
            : {}),
        },
        draft.text,
      )
      return true
    })
    input.current?.focus()
  }
  const revise = (note: Note, action: 'remove' | 'first' | 'steer' | 'edit') =>
    perform(() => {
      const next = action === 'edit' && note.kind === 'followup' ? editingControls : undefined
      if (next) {
        const invalid = controlsError(next, models)
        if (invalid) throw Error(invalid)
      }
      return api.revise(
        job.id,
        note.id,
        action,
        action === 'edit' ? note.text.trim() : undefined,
        action === 'edit' ? note.skillOptions : undefined,
        next,
      )
    })
  const showError = error && <p role="alert">{error}</p>
  return (
    <>
      <div className="guidance">
        {accepts && pending.length > 0 && (
          <div className="inbox">
            <button
              className="row"
              aria-expanded={!collapsed}
              aria-label="待处理消息"
              onClick={() => collapse(!collapsed)}
            >
              {[steer.length && '待引导 ' + steer.length, queue.length && '排队 ' + queue.length]
                .filter(Boolean)
                .join(' · ')}
              <ChevronDown />
            </button>
            {!collapsed && (
              <div className="queued">
                {[...steer, ...queue].map((note, index) => (
                  <div key={note.id} className="row">
                    <small>{note.kind === 'steer' ? '引导' : '队列 ' + (index - steer.length + 1)}</small>
                    <span title={note.text}>{note.text}</span>
                    {note.controls && (
                      <small className="queued-model" title={note.controls.selectedModel || '自动选择模型'}>
                        {note.strategy && note.strategy !== 'auto' ? strategyName(note.strategy) + ' · ' : ''}
                        {(note.controls.selectedModel.split(':').slice(1).join(':') || '自动') +
                          ' · ' +
                          thinkingLabels[note.controls.thinking]}
                      </small>
                    )}
                    {note.kind === 'followup' && (
                      <>
                        {note !== queue[0] && (
                          <button
                            className="icon"
                            title="移到队首"
                            aria-label="移到队首"
                            disabled={busy || !running}
                            onClick={() => revise(note, 'first')}
                          >
                            <ArrowUpToLine />
                          </button>
                        )}
                        <button
                          className="flat"
                          title="改为引导当前任务"
                          disabled={busy || !running}
                          onClick={() => revise(note, 'steer')}
                        >
                          <Send />
                          改为引导
                        </button>
                      </>
                    )}
                    <button
                      className="icon"
                      title="编辑消息"
                      aria-label="编辑消息"
                      disabled={busy || !running}
                      onClick={() => {
                        fail('')
                        edit(note)
                      }}
                    >
                      <Pencil />
                    </button>
                    <button
                      className="icon"
                      title="撤回消息"
                      aria-label="撤回消息"
                      disabled={busy || !running}
                      onClick={() => revise(note, 'remove')}
                    >
                      <X />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {!editing && showError}
        {question ? (
          <Interview
            question={question}
            job={job}
            control={control}
            draft={draft}
            write={write}
            disabled={blocked || busy}
          />
        ) : (
          <div className="composer" {...attachments.events}>
            {attachments.strip}
            {canMention && mentions.menu}
            <textarea
              ref={input}
              {...mentions.events}
              aria-label={accepts ? '途中消息' : '会话消息'}
              placeholder={placeholder()}
              rows={1}
              value={draft.text}
              autoFocus={!live}
              readOnly={busy}
              maxLength={maxLength}
              onPaste={limitPaste(fail)}
              onChange={(e) => {
                if (error) fail('')
                write({ text: e.target.value })
              }}
              onKeyDown={(e) => {
                if (canMention && mentions.handle(e)) return
                if (
                  e.nativeEvent.isComposing ||
                  e.shiftKey ||
                  e.key !== 'Enter' ||
                  !(prefs.submitKey === 'enter' || e.ctrlKey || e.metaKey)
                )
                  return
                e.preventDefault()
                if (text && !e.repeat) void submit()
              }}
            />
            {draft.text.length > maxLength - 300 && (
              <small className="char-limit">
                {draft.text.length} / {maxLength}
              </small>
            )}
            {!options && playControl}
            {options && accepts && queued && (
              <div className="prompt-options">
                <Strategy value={draft.strategy} set={(strategy) => write({ strategy })} disabled={busy} />
                {playControl}
                <SkillControls
                  prefs={prefs}
                  value={skillOptions}
                  onChange={(value) => write({ skillOptions: value })}
                />
                {!planning && (
                  <ArtReview
                    value={queueControls.visualReview ?? prefs.visualReview}
                    direct={prefs.writeMode === 'direct'}
                    set={(visualReview) => write({ controls: { ...controls, visualReview } })}
                  />
                )}
                {!planning && (
                  <ImageMode
                    value={queueControls.imageMode ?? 'auto'}
                    disabled={queueOff}
                    set={(imageMode) => write({ controls: { ...controls, imageMode } })}
                  />
                )}
              </div>
            )}
            {options && !live && mode === 'pi' && (
              <div className="prompt-options">
                <Strategy value={draft.strategy} set={(strategy) => write({ strategy })} disabled={busy} />
                {playControl}
                <SkillControls
                  prefs={prefs}
                  entry={
                    configured && !planning && rounds > 0
                      ? { id: job.id, approved: entryGrant, setApproved: approveEntry }
                      : undefined
                  }
                  value={skillOptions}
                  onChange={(value) => {
                    write({ skillOptions: value })
                    if (!document.querySelector('dialog[open]')) input.current?.focus()
                  }}
                />
                {!planning && rounds > 0 && (
                  <ArtReview
                    value={controls.visualReview ?? prefs.visualReview}
                    direct={prefs.writeMode === 'direct'}
                    set={(visualReview) => write({ controls: { ...controls, visualReview } })}
                  />
                )}
                {!planning && rounds > 0 && (
                  <ImageMode
                    value={controls.imageMode ?? 'auto'}
                    set={(imageMode) => write({ controls: { ...controls, imageMode } })}
                  />
                )}
              </div>
            )}
            <div className="row actions" data-queue={accepts && queued}>
              {((!live && mode === 'pi') || (accepts && queued)) && (
                <button
                  className="icon"
                  title="策略、试玩、技能和轮数"
                  aria-label="继续任务选项"
                  aria-expanded={options}
                  onClick={() => toggle(!options)}
                >
                  {options ? <X /> : <Plus />}
                </button>
              )}
              {options && ((!live && mode === 'pi') || (accepts && queued)) && (
                <button
                  className="icon"
                  title={
                    draft.fixed
                      ? '解除固定运行参数'
                      : '固定协作方式、模型、轮数、技能与生图策略（试玩仅本次）'
                  }
                  aria-pressed={!!draft.fixed}
                  onClick={() =>
                    write(
                      draft.fixed
                        ? { fixed: false }
                        : { fixed: true, rounds, skillOptions, controls, strategy: draft.strategy },
                    )
                  }
                >
                  <Pin fill={draft.fixed ? 'currentColor' : 'none'} />
                </button>
              )}
              {accepts ? (
                <>
                  <button
                    className="flat"
                    aria-label="引导本次"
                    aria-pressed={!queued}
                    onClick={() => {
                      choose('steer')
                      input.current?.focus()
                    }}
                    disabled={busy || !running || finishing}
                    title="在下一个可用步骤引导当前任务"
                  >
                    <Send />
                    <span>引导本次</span>
                  </button>
                  {allowQueue && (
                    <button
                      className="flat"
                      aria-label="排队续跑"
                      aria-pressed={queued}
                      onClick={() => {
                        choose('followup')
                        input.current?.focus()
                      }}
                      disabled={busy || !running}
                      title="在本次结束后依次启动新任务，使用额外模型额度"
                    >
                      <ListEnd />
                      <span>排队续跑</span>
                    </button>
                  )}
                  {queued ? (
                    options && (
                      <ModelControls
                        models={models}
                        value={queueControls}
                        set={(controls) => write({ controls })}
                      />
                    )
                  ) : (
                    <small>{job.workflow?.paused ? '继续后送达' : '在下一可用步骤送达'}</small>
                  )}
                </>
              ) : live ? (
                <small>{running ? (job.task.chat ? '可以先写下一条消息' : '正在运行') : '正在停止'}</small>
              ) : (
                <>
                  {attachments.picker}
                  {detached ? (
                    <>
                      <button className="flat attach-project" onClick={attach} disabled={blocked || busy}>
                        <FolderPlus />
                        选择项目
                      </button>
                      {!prefs.localOnly && (
                        <button
                          className="flat"
                          disabled={busy || blocked}
                          onClick={() => {
                            write({
                              mode: 'pi',
                              create: true,
                              rounds: rounds || 1,
                              text: text || '按刚才讨论的构想，从空白 Web 工程开始制作游戏。',
                            })
                            input.current?.focus()
                          }}
                        >
                          <Gamepad2 /> 创造游戏
                        </button>
                      )}
                    </>
                  ) : !prefs.localOnly ? (
                    <ModePicker
                      value={
                        mode === 'pi'
                          ? planning
                            ? 'plan'
                            : rounds === 0
                              ? 'review'
                              : create
                                ? 'create'
                                : 'pi'
                          : mode
                      }
                      localOnly={prefs.localOnly}
                      disabled={busy}
                      onChange={(next) => {
                        write({
                          mode: next === 'chat' || next === 'local' ? next : 'pi',
                          create: next === 'create' || (next === 'plan' && create),
                          strategy: next === 'plan' ? 'plan' : planning ? 'auto' : draft.strategy,
                          rounds:
                            next === 'review'
                              ? 0
                              : (next === 'pi' || next === 'create') && !rounds
                                ? prefs.rounds || 1
                                : draft.rounds,
                        })
                        toggle(false)
                        input.current?.focus()
                      }}
                    />
                  ) : (
                    <small>本地检查</small>
                  )}
                  {mode === 'local' && (text || attachments.pending > 0) && (
                    <small>{attachments.pending ? '参考图未发送' : '文字仅作本地备注'}</small>
                  )}
                  <div className="grow" />
                  {mode !== 'local' && !prefs.localOnly && (
                    <ModelControls
                      connect={settings}
                      textChat={textChat}
                      models={models}
                      value={controls}
                      set={(controls) => write({ controls })}
                    />
                  )}
                </>
              )}
              {live && <div className="grow" />}
              {options && !planning && ((!live && mode === 'pi') || (accepts && queued)) && (
                <select
                  aria-label="本次迭代轮数"
                  title="轮数是上限，达标或连续未通过时会提前停止。0 轮仅评审，不改文件"
                  className="reply-rounds"
                  value={live ? Math.max(1, rounds) : rounds}
                  disabled={busy}
                  onChange={(e) => write({ rounds: Number(e.target.value) })}
                >
                  {Array.from({ length: 21 }, (_, n) =>
                    live && n === 0 ? null : (
                      <option value={n} key={n}>
                        {n ? '最多 ' + n + ' 轮' : '仅评审'}
                      </option>
                    ),
                  )}
                </select>
              )}
              {running && job.workflow && !finishing && (
                <PauseTask flow={job.workflow} control={control} disabled={blocked || busy} />
              )}
              {live && (
                <button
                  className="icon stop-job"
                  aria-label="停止任务"
                  disabled={!running || busy}
                  title="停止任务和后续队列，保留当前最佳版"
                  onClick={() => api.stop(job.id)}
                >
                  <Square />
                </button>
              )}
              {(!live || accepts) && (
                <button
                  className={repeat ? 'subtle repeat' : 'submit'}
                  aria-label={label}
                  title={label + (text ? ' · ' + key : '')}
                  disabled={disabled}
                  onClick={submit}
                >
                  {repeat && label}
                  {busy ? <LoaderCircle className="spin" /> : <ArrowUp />}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      {editing && (
        <Dialog
          title="编辑消息"
          close={() => {
            if (!busy) edit(undefined)
          }}
        >
          <div className="form">
            <textarea
              rows={5}
              maxLength={2000}
              autoFocus
              aria-label="消息内容"
              value={editing.text}
              readOnly={busy}
              onChange={(e) => edit({ ...editing, text: e.target.value })}
            />
            {editing.kind === 'followup' && <small>协作方式 · {strategyName(editing.strategy)}</small>}
            {editing.kind === 'followup' && !stale && (
              <div className="prompt-options">
                <ModelControls
                  models={models}
                  value={editingControls}
                  set={(controls) => edit({ ...editing, controls })}
                />
                {editing.strategy !== 'plan' && (
                  <ImageMode
                    value={queueOff ? 'off' : (editingControls.imageMode ?? 'auto')}
                    disabled={queueOff}
                    set={(imageMode) => edit({ ...editing, controls: { ...editingControls, imageMode } })}
                  />
                )}
              </div>
            )}
            {editing.kind === 'followup' && !stale && (
              <SkillControls
                prefs={prefs}
                value={editing.skillOptions ?? job.task.skillOptions ?? prefs.skillOptions}
                onChange={(value) => edit({ ...editing, skillOptions: value })}
              />
            )}
            {stale && <p>原消息已不在等待中，修改未发送。</p>}
            {showError}
            <div className="row">
              <div className="grow" />
              <button className="flat" disabled={busy} onClick={() => edit(undefined)}>
                取消
              </button>
              <button
                className="primary"
                disabled={busy || !editing.text.trim()}
                onClick={() => {
                  if (stale) {
                    if (reuse(editing.text)) edit(undefined)
                    else fail('草稿放不下这条消息，请先缩短消息。')
                  } else void revise(editing, 'edit')
                }}
              >
                {stale ? '转入草稿' : '保存修改'}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
