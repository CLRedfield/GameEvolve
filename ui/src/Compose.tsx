import { useStudio } from './Studio.js'
import type { ProjectInfo } from '../../src/adapters/project.js'
import { useState, useRef, useEffect } from 'react'
import type { ImageModel } from '../../src/desktop/shared.js'
import { ImageService, strategies } from './ImageService.js'
import { useImages } from './References.js'
import { useSkillMentions } from './SkillMentions.js'
import { SkillControls } from './SkillControls.js'
import { requestLimit } from '../../src/messages.js'
import { Sources } from './Sources.js'
import {
  ModePicker,
  type SendMode,
  ModelControls,
  Strategy,
  PlayControl,
  controlsFor,
  controlsError,
  selectable,
  ImageMode,
  ArtReview,
} from './ModelControls.js'
import { selectedFields } from '../../src/model-controls.js'
import type { Preferences } from '../../src/desktop/preferences.js'
import {
  ArrowUp,
  ChevronDown,
  Folder,
  FolderOpen,
  MessagesSquare,
  ArrowRight,
  Paperclip,
  SlidersHorizontal,
  Gamepad2,
  Palette,
  AudioWaveform,
  X,
  Check,
  Monitor,
  Clock,
  SquareStack,
  RotateCcw,
  FileJson,
  Plus,
} from 'lucide-react'
import { api, Dialog, Mark, message, leaf, limitPaste, type Task, type Model } from './common.js'

const ideas = [
  {
    name: '一起想玩法',
    icon: Gamepad2,
    text: '我想做一款单局三分钟的小游戏。帮我想两个有取舍、可以快速做出原型的玩法。',
  },
  {
    name: '设计新手引导',
    icon: MessagesSquare,
    text: '怎么让玩家在前 30 秒学会核心操作，又不用看一大段教程？',
  },
  { name: '打磨操作反馈', icon: AudioWaveform, text: '按钮按下去像没反应。怎么区分输入延迟和视觉反馈不够？' },
]
const creationIdeas = [
  {
    name: '潮汐解谜',
    icon: Gamepad2,
    text: '做一款潮汐解谜游戏。让涨落潮改变通行路线，后面的谜题要用到前面发现的规律。',
  },
  {
    name: '经营夜市',
    icon: MessagesSquare,
    text: '我想经营一家夜市小店。备货、客人的口味和临时天气都影响当晚的选择。',
  },
  {
    name: '战术防守',
    icon: Palette,
    text: '设计一款能反复挑战的战术防守游戏，用有限资源组合出不同打法，不靠单纯堆血量增加难度。',
  },
]
const suggestions = [
  {
    name: '统一美术风格',
    icon: Palette,
    text: '对照游戏里的角色和场景，调整最不协调的界面，让它看起来像同一款游戏。',
  },
  {
    name: '试玩并改进',
    icon: Gamepad2,
    text: '像新玩家一样试玩开局，找出最容易卡住的地方。改好后再走一遍，告诉我有什么区别。',
  },
  {
    name: '打磨操作反馈',
    icon: AudioWaveform,
    text: '检查选中、取消和失败时的视觉反馈，在不改变游戏规则的前提下，让操作结果更易辨认。',
  },
]
type Props = {
  prefs: Preferences
  task: Task
  set: (t: Task) => void
  models: Model[]
  pick: () => void
  sites: string[]
  selectSite: (site: string) => void
  recent?: { title: string; hint: string; show: () => void }
  settings: () => void
  busy: boolean
  onRun: (t: Task, images?: string[]) => void
  example: () => void
  alert: (m: string) => void
  parent?: string
}
export function Compose({
  prefs,
  sites,
  selectSite,
  recent,
  task: t,
  set,
  models,
  pick,
  settings,
  busy,
  onRun,
  example,
  alert,
  parent,
}: Props) {
  const studio = useStudio()
  const [details, toggle] = useState(false)
  const [info, identify] = useState<ProjectInfo>()
  const [problem, warn] = useState('')
  const unity = info?.engine === 'unity'
  useEffect(() => {
    let active = true
    identify(undefined)
    warn('')
    if (t.site && !t.chat)
      void api
        .projectInfo(t.site)
        .then((value) => {
          if (active) identify(value)
        })
        .catch((e) => {
          if (active) warn(message(e))
        })
    return () => {
      active = false
    }
  }, [t.site, t.chat])
  const [popup, open] = useState('')
  const [images, showImages] = useState<ImageModel[]>([])
  const writeNotice =
    t.mode === 'init' || prefs.writeMode === 'isolate'
      ? '只改副本，原项目不变'
      : prefs.writeMode === 'direct'
        ? '验收通过后写回原工程'
        : '确认后才写回原工程'
  const imageMode = t.imageMode ?? prefs.imageMode
  const controls = controlsFor(t, prefs, models, false)
  const input = useRef<HTMLTextAreaElement>(null)
  const pi = t.mode === 'pi',
    create = !!(pi && t.create),
    chat = !!(pi && t.chat),
    planning = pi && !chat && t.strategy === 'plan',
    init = t.mode === 'init',
    hasConfig = !!t.config && !init && !chat
  const review = pi && !chat && !planning && t.rounds === 0
  const autoChat =
    pi && !create && !t.site && !planning && !review && !t.config && (!t.strategy || t.strategy === 'auto')
  const discussing = chat || autoChat
  const attachments = useImages(pi, parent ?? 'new', busy)
  const connected = models.some(selectable)
  const textChat = !!discussing && !attachments.pending
  const mode: SendMode = create ? 'create' : chat ? 'chat' : planning ? 'plan' : review ? 'review' : t.mode
  const localScan = !pi && !init && !hasConfig
  const changeMode = (next: SendMode) => {
    const auto = next === 'pi' || next === 'create'
    update({
      mode: next === 'local' || next === 'init' ? next : 'pi',
      chat: next === 'chat',
      create: next === 'create' || (next === 'plan' && create) || undefined,
      ...(next === 'create' &&
        !t.site && { entry: 'index.html', edit: undefined, state: undefined, config: undefined }),
      strategy: next === 'plan' ? 'plan' : auto && t.strategy !== 'plan' ? t.strategy : 'auto',
      rounds: next === 'review' ? 0 : auto && t.rounds === 0 ? prefs.rounds || 1 : t.rounds,
    })
    toggle(false)
    requestAnimationFrame(() => input.current?.focus())
  }
  useEffect(() => {
    if (popup === 'advanced' && pi && !planning && !review)
      void api
        .imageModels()
        .then(showImages)
        .catch(() => showImages([]))
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        if (popup) open('')
        else if (!e.defaultPrevented) toggle(false)
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [popup, pi, planning, review])
  const update = (changes: Partial<Task>) => set({ ...t, ...changes })
  const mentions = useSkillMentions(input, t.goal ?? '', (goal) => update({ goal }), prefs)
  const choose = async () => {
    const config = await api.chooseConfig()
    if (config)
      update({
        config: config.path,
        rounds: config.rounds,
        mode: init ? 'local' : t.mode,
      })
  }
  const submit = () => {
    if (busy || attachments.loading) return
    if (pi && studio.compose(t.goal ?? '')) return
    if (!discussing && problem) {
      alert(problem)
      return
    }
    if (pi && prefs.localOnly) {
      settings()
      return
    }
    if (!create && !t.site && (!discussing || !t.goal?.trim())) {
      if (discussing) {
        input.current?.focus()
        if (!connected) settings()
      } else pick()
      return
    }
    if (pi && !t.goal?.trim() && (!hasConfig || chat)) {
      input.current?.focus()
      alert(discussing ? '先输入想讨论的问题。' : '写下本次迭代的目标，或载入已有配置。')
      return
    }
    if (pi && !chat && !planning && t.design === 'reset' && !(t.rounds ?? prefs.rounds)) {
      alert('重新定稿需要至少 1 轮，请调整轮数后发送。')
      return
    }
    if (pi && !connected) {
      settings()
      return
    }
    const invalid = pi && controlsError(controls, models, textChat)
    if (invalid) {
      alert(invalid)
      return
    }
    if (discussing) {
      onRun(
        {
          mode: 'pi',
          site: t.site,
          feedback: t.goal!.trim(),
          chat: true,
          imageMode: 'off',
          timeout: t.timeout ?? prefs.timeout,
          budgetMinutes: t.budgetMinutes,
          skillOptions: t.skillOptions ?? prefs.skillOptions,
          ...selectedFields(controls.selectedModel),
          subscriptionOnly: controls.subscriptionOnly,
          thinking: controls.thinking,
          ...(t.site && {
            config: t.config,
            access: t.config
              ? parent
                ? t.access
                : undefined
              : t.edit?.length
                ? undefined
                : (t.access ?? 'auto'),
            browser: t.browser,
            ...(t.config
              ? {}
              : { entry: t.entry, width: t.width, height: t.height, edit: t.edit, state: t.state }),
          }),
        },
        attachments.images,
      )
      return
    }
    const payload: Task = {
      site: t.site,
      mode: t.mode,
      browser: t.browser || prefs.browser,
      rounds: localScan ? 0 : (t.rounds ?? prefs.rounds),
    }
    if (pi)
      Object.assign(payload, {
        create: create || undefined,
        goal: t.goal?.trim() || undefined,
        strategy: t.strategy,
        playMode: t.playMode,
        design: planning ? undefined : t.design,
        preferences: t.preferences,
        chat: false,
        skillOptions: t.skillOptions ?? prefs.skillOptions,
        timeout: t.timeout || prefs.timeout,
        ...selectedFields(controls.selectedModel),
        subscriptionOnly: controls.subscriptionOnly,
        thinking: controls.thinking,
      })
    if (pi) {
      payload.imageMode = planning || review ? 'off' : imageMode
      payload.visualReview = controls.visualReview
    }
    if (pi && !planning && !review && imageMode !== 'off' && t.imageModel)
      Object.assign(payload, { imageProvider: t.imageProvider, imageModel: t.imageModel })
    if (!init)
      Object.assign(payload, {
        stopAfter: t.stopAfter,
        budgetMinutes: t.budgetMinutes || undefined,
        video: !unity && t.video !== false,
        feedback: t.feedback?.trim() || undefined,
      })
    if (hasConfig) {
      payload.config = t.config
      if (parent) payload.access = t.access
    } else
      Object.assign(payload, {
        width: t.width ?? 1280,
        height: t.height ?? 720,
        entry: unity ? (info.scenes.includes(t.entry ?? '') ? t.entry : info.entry) : t.entry || 'index.html',
        // An unconfigured scan uses local probes only. If the user later
        // chooses Auto on this project, its own generated probe list isn't a
        // user-imposed file restriction. Explicit files always remain fixed.
        access: ((pi && !chat) || localScan) && !t.edit?.length ? 'auto' : undefined,
        state: unity && !['@auto', 'ReadState'].includes(t.state ?? '') ? undefined : t.state || undefined,
        edit: t.edit?.length ? t.edit : undefined,
      })
    onRun(payload, attachments.images)
  }
  const buttonText =
    !t.site && !discussing && !create
      ? '选择要运行的项目'
      : init
        ? '生成配置'
        : !pi
          ? '开始本地检查'
          : !connected
            ? '连接模型'
            : discussing
              ? '发送问题'
              : planning
                ? '制定计划'
                : review
                  ? '开始评审'
                  : create
                    ? '开始制作'
                    : '发送'
  const headline = create
    ? planning
      ? '先为游戏制定计划'
      : '想做一款什么游戏？'
    : init
      ? '为游戏生成回放配置'
      : !pi
        ? '检查游戏运行情况'
        : chat
          ? '想聊点什么？'
          : planning
            ? '想先弄清楚什么？'
            : review
              ? '想重点看看哪里？'
              : parent
                ? '接下来，想做什么？'
                : t.site
                  ? '想改进游戏的哪个地方？'
                  : '今天想做点什么？'
  const projectName = !t.site
    ? create
      ? '空白 Web 工程'
      : '选择项目'
    : parent && leaf(t.site) === 'play'
      ? '保留版'
      : leaf(t.site)
  const menu = (name: string) => open(name === popup ? '' : name)
  const playControl = pi && !chat && (
    <PlayControl
      value={t.playMode}
      request={t.feedback || t.goal}
      compact={!details}
      set={(playMode) => update({ playMode })}
    />
  )
  return (
    <section className="compose appear">
      <div className="focus-area">
        <div className="welcome">
          <Mark size={44} />
          <h1>{headline}</h1>
        </div>
        <div className="composer" {...attachments.events}>
          {attachments.strip}
          {pi && mentions.menu}
          {pi ? (
            <textarea
              ref={input}
              autoFocus
              {...mentions.events}
              maxLength={requestLimit}
              onPaste={limitPaste(alert)}
              value={t.goal || ''}
              onChange={(e) => update({ goal: e.target.value })}
              onKeyDown={(e) => {
                if (mentions.handle(e)) return
                if (
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing &&
                  (prefs.submitKey === 'enter' || e.ctrlKey || e.metaKey)
                ) {
                  e.preventDefault()
                  if (!e.repeat) submit()
                }
              }}
              placeholder={
                create
                  ? '说说玩家要做什么，或写下一句灵感。玩法、内容量和制作阶段会按需规划…'
                  : discussing
                    ? chat
                      ? '问个问题，或一起推敲游戏设计…'
                      : '聊聊游戏想法，或选择项目让我动手…'
                    : hasConfig
                      ? '沿用配置目标，或输入新的改进方向…'
                      : planning
                        ? '描述想调查的问题或待规划的功能，不改项目…'
                        : review
                          ? '描述想检查的地方，只评审、不修改…'
                          : '说说你想要的变化，输入 $ 选择技能…'
              }
              rows={2}
              aria-label={create ? '游戏构想' : discussing ? '问题' : '迭代目标'}
            />
          ) : (
            <div className="introtext">
              {init
                ? '在本地识别控件、画布和状态接口，保存首屏与可编辑的 project.json。不会修改原始项目。'
                : localScan
                  ? '自动识别首屏，检查按钮大小、遮挡和运行错误。不用登录，也不用先准备配置。'
                  : '按配置回放操作，检查验收条件。如果配置了可调变量，也会尝试改进副本。'}
            </div>
          )}
          {hasConfig && (
            <div className="attach">
              <FileJson size={15} />
              <span title={t.config}>{leaf(t.config!)}</span>
              <button aria-label="移除配置" onClick={() => update({ config: undefined })}>
                <X size={14} />
              </button>
            </div>
          )}
          {pi && (t.goal?.length ?? 0) > requestLimit - 500 && (
            <small className="char-limit">
              {t.goal?.length} / {requestLimit}
            </small>
          )}
          {!details && playControl}
          {details && !chat && (
            <div className="prompt-options">
              {pi && !chat && <Strategy value={t.strategy} set={(strategy) => update({ strategy })} />}
              {playControl}
              {pi && !chat && !hasConfig && t.site && !parent && (
                <Sources site={t.site} paths={t.edit} set={(edit) => update({ edit })} />
              )}
              {pi && !chat && (
                <SkillControls
                  prefs={prefs}
                  value={t.skillOptions ?? prefs.skillOptions}
                  onChange={(skillOptions) => update({ skillOptions })}
                />
              )}
              {pi && !chat && !planning && !review && (
                <ArtReview
                  value={controls.visualReview ?? prefs.visualReview}
                  set={(visualReview) => update({ visualReview })}
                  direct={!create && prefs.writeMode === 'direct'}
                />
              )}
              {pi && !chat && !planning && !review && (
                <ImageMode value={imageMode} set={(imageMode) => update({ imageMode })} />
              )}
              {!init && (
                <button aria-label="载入配置" className="flat" title="载入 project.json" onClick={choose}>
                  <Paperclip /> 载入配置
                </button>
              )}
              {!init && !planning && !localScan && (
                <div className="relative">
                  <button className="flat" onClick={() => menu('round')} title="最大迭代轮数">
                    {t.rounds === 0 ? '仅评审' : '最多 ' + (t.rounds ?? 5) + ' 轮'}
                    <ChevronDown size={13} />
                  </button>
                  {popup === 'round' && (
                    <div className="popup rounds">
                      {pi &&
                        [
                          { label: '快速', rounds: 2, budgetMinutes: 5 },
                          { label: '标准', rounds: 5, budgetMinutes: 20 },
                          { label: '深入', rounds: 12, budgetMinutes: 60 },
                        ].map(({ label, rounds, budgetMinutes }) => (
                          <button
                            key={label}
                            title="仅调整轮数与时间，不改变权限或试玩上限"
                            onClick={() => {
                              update({ rounds, budgetMinutes })
                              open('')
                            }}
                          >
                            {label} · {rounds} 轮 / {budgetMinutes} 分
                          </button>
                        ))}
                      {[0, 1, 3, 5, 10, 20].map((n) => (
                        <button
                          key={n}
                          onClick={() => {
                            update({ rounds: n })
                            open('')
                          }}
                        >
                          {n ? n + ' 轮' : '仅评审'}
                          {(t.rounds ?? 5) === n && <Check />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <button aria-label="运行设置" className="flat" onClick={() => open('advanced')}>
                <SlidersHorizontal />
                运行设置
              </button>
            </div>
          )}
          <div className="row actions model-actions">
            {!chat && (
              <button
                className="icon"
                title="文件、技能、试玩、轮数和运行设置"
                aria-label="任务选项"
                aria-expanded={details}
                onClick={() => toggle(!details)}
              >
                {details ? <X /> : <Plus />}
              </button>
            )}
            {attachments.picker}
            <ModePicker value={mode} onChange={changeMode} localOnly={prefs.localOnly} initial />
            <div className="grow" />
            {pi && (
              <ModelControls
                textChat={textChat}
                models={models}
                connect={settings}
                value={controls}
                set={({ selectedModel, thinking, subscriptionOnly }) =>
                  update({ ...selectedFields(selectedModel), thinking, subscriptionOnly })
                }
              />
            )}
            {!pi && !init && !hasConfig && (
              <button className="flat" title="载入 project.json" onClick={choose}>
                <Paperclip />
                载入配置
              </button>
            )}
            <button
              className="submit"
              aria-label={buttonText}
              title={busy ? '任务正在运行' : buttonText + (prefs.submitKey === 'ctrl' ? '  Ctrl ↵' : '  ↵')}
              onClick={submit}
              disabled={
                busy ||
                attachments.loading ||
                (pi && connected && (!t.site ? discussing || create : !hasConfig) && !t.goal?.trim())
              }
            >
              <ArrowUp size={21} strokeWidth={2.4} />
            </button>
          </div>
        </div>
        <div className="context-row row">
          <button
            className="choose"
            title={t.site || '打开 Web 游戏目录或 Unity 工程'}
            aria-label="选择项目"
            onClick={() => (sites.length || t.site ? open('project') : pick())}
          >
            <Folder />
            <span>{projectName}</span>
            <ChevronDown />
          </button>
          <span className="context-note" title={t.site}>
            {create
              ? planning
                ? '先出策划，不制作游戏'
                : '独立制作 · 不写回原目录'
              : discussing
                ? t.site
                  ? '仅聊天，不读取项目'
                  : '未选项目时仅聊天'
                : (t.site ? (unity ? 'Unity' : 'Web') + ' · ' : '') +
                  (init || localScan
                    ? '只在本机检查，不改原项目'
                    : planning || review
                      ? '只读，不改游戏'
                      : writeNotice)}
          </span>
          <div className="grow" />
          {autoChat && !chat && !prefs.localOnly && (
            <button className="flat" onClick={() => changeMode('create')}>
              <Gamepad2 /> 创造游戏
            </button>
          )}
          {pi && !connected && !parent && (
            <button className="flat offline" onClick={() => changeMode('local')}>
              试试本地检查 <ArrowRight />
            </button>
          )}
        </div>
        {problem && !chat && (
          <p className="form-problem" role="alert">
            {problem}
          </p>
        )}
        {pi && !t.goal && !parent && prefs.suggestions && (
          <div className="suggestions row">
            {(create ? creationIdeas : discussing ? ideas : suggestions).map(({ icon: Icon, name, text }) => (
              <button
                key={name}
                title={text}
                onClick={() => {
                  update({ goal: [t.goal?.trim(), text].filter(Boolean).join('\n').slice(0, requestLimit) })
                  input.current?.focus()
                }}
              >
                <Icon />
                {name}
              </button>
            ))}
          </div>
        )}
        {!t.goal && !t.site && !parent && !create && !chat && (
          <button className="resume-last" type="button" onClick={example} disabled={busy}>
            <Gamepad2 />
            <span>雾岬信号</span>
            <small>体验本地复测 · 无需登录</small>
            <ArrowRight />
          </button>
        )}
        {recent && !t.goal && !parent && pi && (
          <button className="resume-last" onClick={recent.show}>
            <RotateCcw />
            <span>{recent.title}</span>
            <small>{recent.hint}</small>
            <ArrowRight />
          </button>
        )}
        {pi && !chat && !planning && !review && imageMode !== 'off' && t.imageModel && (
          <button className="feedbackHint" onClick={() => open('advanced')}>
            <Palette />
            生图通道 · {t.imageModel}
          </button>
        )}
        {t.feedback && !chat && (
          <button className="feedbackHint" onClick={() => open('advanced')}>
            <RotateCcw />
            已带入反馈：{t.feedback}
          </button>
        )}
      </div>
      <div className="disclaimer">
        {discussing
          ? attachments.images
            ? '会发送问题、所附参考图、近期对话和已授权的经验与技能。'
            : '只发送问题、近期对话和已授权的经验与技能。'
          : pi
            ? '会按需向模型发送授权范围内的源码、实机画面和相关经验。'
            : '不使用在线模型。'}
        {!chat && unity && (
          <div>
            Unity {info.version} ·{' '}
            {info.entry
              ? leaf(t.entry && info.scenes.includes(t.entry) ? t.entry : info.entry)
              : '没有启用的构建场景'}{' '}
            · PlayMode 会在本机执行脚本，请使用可信工程
          </div>
        )}
      </div>
      {popup === 'project' && (
        <Dialog title="选择项目" close={() => open('')}>
          <div className="project-list">
            <button
              className="nav"
              onClick={() => {
                open('')
                pick()
              }}
            >
              <FolderOpen />
              打开其他文件夹
            </button>
            {t.site && !parent && (
              <button
                className="nav"
                onClick={() => {
                  open('')
                  selectSite('')
                }}
              >
                <X />
                取消关联项目
              </button>
            )}
            {sites.length > 0 && <small>最近项目</small>}
            {sites.map((site) => (
              <button
                key={site}
                className="nav"
                title={site}
                onClick={() => {
                  open('')
                  selectSite(site)
                }}
              >
                <Folder />
                <span>
                  {leaf(site)}
                  <small>{site}</small>
                </span>
                {site === t.site && <Check />}
              </button>
            ))}
          </div>
        </Dialog>
      )}
      {popup === 'round' && <div className="dismiss" onClick={() => open('')} />}
      {popup === 'advanced' && (
        <Dialog title="运行设置" close={() => open('')}>
          <div className="form">
            {!unity && (
              <label>
                <Monitor />
                测试浏览器
                <select
                  value={t.browser || 'chrome'}
                  onChange={(e) => update({ browser: e.target.value as Task['browser'] })}
                >
                  <option value="chrome">Google Chrome</option>
                  <option value="msedge">Microsoft Edge</option>
                  <option value="chromium">Playwright Chromium</option>
                </select>
              </label>
            )}
            {hasConfig ? (
              <p>入口、分辨率、操作与可改文件由配置指定。</p>
            ) : (
              <>
                {unity ? (
                  <label>
                    启动场景
                    <select
                      value={info.scenes.includes(t.entry ?? '') ? t.entry : info.entry}
                      onChange={(e) => update({ entry: e.target.value })}
                    >
                      {info.scenes.map((path) => (
                        <option key={path}>{path}</option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label>
                    入口文件
                    <input
                      type="text"
                      placeholder="index.html"
                      value={t.entry ?? ''}
                      onChange={(e) => update({ entry: e.target.value })}
                    />
                  </label>
                )}
                <label>
                  主视口
                  <div className="row">
                    <input
                      type="number"
                      min="240"
                      max="4096"
                      value={t.width ?? 1280}
                      onChange={(e) => update({ width: +e.target.value })}
                    />{' '}
                    ×{' '}
                    <input
                      type="number"
                      min="200"
                      max="4096"
                      value={t.height ?? 720}
                      onChange={(e) => update({ height: +e.target.value })}
                    />
                  </div>
                </label>
                <label>
                  只读状态源
                  {unity ? (
                    <select
                      value={['@auto', 'ReadState'].includes(t.state ?? '') ? t.state : ''}
                      onChange={(e) => update({ state: e.target.value || undefined })}
                    >
                      <option value="">{pi ? '由 Agent 选择' : '不指定'}</option>
                      <option value="@auto">自动识别公开字段</option>
                      <option value="ReadState">GameEvolveDriver.ReadState</option>
                    </select>
                  ) : (
                    <input
                      placeholder="可选：@auto、@dom 或 readGame"
                      type="text"
                      value={t.state ?? ''}
                      onChange={(e) => update({ state: e.target.value.trim() })}
                    />
                  )}
                  <small>
                    {unity
                      ? '只读取匹配的公开数值与布尔字段；ReadState 需要项目提供驱动。'
                      : '@auto 读取常见公开字段；@dom 读取 data-ge-state。'}
                  </small>
                </label>
                <label className="stack">
                  可改文件 · 每行一个相对路径
                  <textarea
                    key={popup}
                    rows={2}
                    defaultValue={t.edit?.join('\n') || ''}
                    onChange={(e) =>
                      update({
                        edit: e.target.value
                          .split('\n')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    placeholder="不填写则自动调查。指定路径将限制读取和修改范围。"
                  />
                </label>
              </>
            )}
            {!init && (
              <>
                {!planning && (
                  <>
                    <label>
                      <SquareStack />
                      最多迭代轮数
                      <input
                        type="number"
                        value={t.rounds ?? 5}
                        min="0"
                        max="20"
                        onChange={(e) => update({ rounds: +e.target.value })}
                      />
                    </label>
                    <label>
                      {pi ? '连续未通过时的处理' : '连续未通过时提前停止'}
                      <select
                        value={t.stopAfter ?? ''}
                        onChange={(e) => update({ stopAfter: Number(e.target.value) || undefined })}
                      >
                        <option value="">
                          {pi
                            ? '自主复盘 · 按原阈值返回规划'
                            : hasConfig
                              ? '沿用项目设置'
                              : '默认 · ' + prefs.patience + ' 轮'}
                        </option>
                        {Array.from({ length: 10 }, (_, i) => (
                          <option key={i} value={i + 1}>
                            {i + 1} 轮后停止
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                <label>
                  <Clock />
                  时间预算（分钟）
                  <input
                    type="number"
                    min="1"
                    placeholder="不限"
                    value={t.budgetMinutes ?? ''}
                    onChange={(e) => update({ budgetMinutes: +e.target.value || undefined })}
                  />
                </label>
                {pi && (
                  <label>
                    模型无响应超时（秒）
                    <input
                      type="number"
                      min="1"
                      max="3600"
                      value={t.timeout ?? 180}
                      onChange={(e) => update({ timeout: +e.target.value })}
                    />
                  </label>
                )}
                {pi && !planning && !review && (
                  <>
                    <label>
                      整屏示意图
                      <select
                        value={imageMode}
                        onChange={(e) => update({ imageMode: e.target.value as Task['imageMode'] })}
                      >
                        {Object.entries(strategies).map(([value, name]) => (
                          <option key={value} value={value}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {imageMode !== 'off' && (
                      <>
                        <label>
                          生图通道
                          <ImageService
                            images={images}
                            inherit
                            value={t.imageModel ? t.imageProvider + ':' + t.imageModel : ''}
                            set={(value) => {
                              const item = images.find((m) => m.provider + ':' + m.id === value)
                              update({ imageProvider: item?.provider, imageModel: item?.id })
                            }}
                          />
                        </label>
                        <small>
                          {images.length
                            ? (prefs.confirmImage ? '每张图单独确认。' : '生图自动通过。') +
                              (imageMode === 'always'
                                ? '无合格示意图时只诊断，不试改。'
                                : '美术大改先有合格稿再实现。沿用已有稿；局部工作按需出图。')
                            : '没有可用的生图模型。可在设置中连接，或使用已有参考图。'}
                        </small>
                      </>
                    )}
                  </>
                )}
                {!unity && (
                  <label>
                    录制实机视频
                    <input
                      type="checkbox"
                      checked={t.video !== false}
                      onChange={(e) => update({ video: e.target.checked })}
                    />
                  </label>
                )}
                <label className="stack">
                  玩家反馈
                  <textarea
                    rows={2}
                    placeholder="应保留的体验，或上一版的问题…"
                    value={t.feedback || ''}
                    maxLength={requestLimit}
                    onPaste={limitPaste(alert)}
                    onChange={(e) => update({ feedback: e.target.value })}
                  />
                </label>
              </>
            )}
            {!init && (
              <button className="flat" onClick={choose}>
                <Plus />
                载入配置
              </button>
            )}
            <button className="primary" onClick={() => open('')}>
              完成
            </button>
          </div>
        </Dialog>
      )}
    </section>
  )
}
