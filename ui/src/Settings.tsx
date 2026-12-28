import { useState, useEffect, useRef } from 'react'
import {
  PanelLeft,
  Palette,
  SlidersHorizontal,
  CircleUserRound,
  Compass,
  Monitor,
  ShieldCheck,
  Settings2,
  Search,
  X,
  RotateCcw,
  Check,
} from 'lucide-react'
import { api, message, type Model } from './common.js'
import { defaults, preferencesSchema, type Preferences } from '../../src/desktop/preferences.js'
import { fields, Visuals, Viewport, type Section } from './settings/controls.js'
import { useTools, type ToolsProps } from './settings/tools.js'
import { useAccounts } from './settings/Accounts.js'
import { useSkills } from './settings/Skills.js'
import { strategies } from './ImageService.js'
import './settings/style.css'

const icons = {
  appearance: Palette,
  general: PanelLeft,
  account: CircleUserRound,
  iteration: SlidersHorizontal,
  art: Compass,
  browser: Monitor,
  privacy: ShieldCheck,
  tools: Settings2,
}
type SettingsProps = ToolsProps & {
  initial: 'appearance' | 'account' | 'privacy'
  models: Model[]
  error: string
  refresh: () => Promise<void>
  save: (p: Preferences, base?: string) => Promise<void>
  preview: (p: Preferences) => void
  close: () => void
}
const validation: Record<string, string> = {
  rounds: '迭代轮数应为 0–20 的整数。',
  patience: '连续未改善轮数应为 1–10 的整数。',
  budgetMinutes: '时间预算应为 1–1440 的整数，留空表示不限。',
  timeout: '模型超时应为 1–3600 的整数。',
  width: '宽度应为 240–4096 的整数。',
  height: '高度应为 200–4096 的整数。',
  maxP95Ms: '帧间隔应大于 0 且不超过 10000 毫秒。',
  entry: '请输入项目内的相对入口路径，例如 index.html。',
}
export function Settings({
  state,
  busy,
  onClear,
  initial,
  models,
  error,
  refresh,
  save,
  preview,
  close,
}: SettingsProps) {
  const [p, draft] = useState(state.prefs)
  const [saving, lock] = useState(false)
  const [page, go] = useState<string>(initial)
  const [search, query] = useState('')
  const [note, report] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const dirty = JSON.stringify(p) !== JSON.stringify(state.prefs)
  const change = (patch: Partial<Preferences>) => {
    draft({ ...p, ...patch })
    report('')
  }
  const { toggle, select, number } = fields(p, change)
  const skills = useSkills(p, change)
  const { rows, authPending, testing, updatingApi } = useAccounts({
    models,
    refresh,
    selected: p.selectedModel,
    thinking: p.thinking,
    imageService: p.imageService,
    async onApiChange(oldProvider, connection) {
      // Account actions take effect immediately, without committing any
      // unrelated drafts that may be open in the rest of Settings.
      const adjust = (prefs: Preferences) => {
        const next = { ...prefs }
        if (connection || (oldProvider && prefs.selectedModel.startsWith(oldProvider + ':'))) {
          next.selectedModel = connection ? connection.provider + ':' + connection.model : ''
          if (next.selectedModel !== prefs.selectedModel) next.thinking = 'auto'
        }
        if (
          oldProvider &&
          oldProvider !== connection?.provider &&
          prefs.imageService.startsWith(oldProvider + ':')
        )
          next.imageService = ''
        return next
      }
      const saved = adjust(state.prefs)
      if (
        saved.selectedModel !== state.prefs.selectedModel ||
        saved.imageService !== state.prefs.imageService
      )
        await save(saved)
      draft(adjust)
    },
    change,
    offline: p.localOnly || state.prefs.localOnly,
    error,
    busy,
  })
  const { storage, diagnostics, info, working } = useTools({
    state,
    busy,
    onClear,
    draft: p,
    report,
    replace: draft,
  })
  const sections: (Section & { id: keyof typeof icons })[] = [
    { id: 'appearance', label: '外观', items: Visuals(p, change) },
    {
      id: 'general',
      label: '工作台',
      items: [
        select('startup', '启动页面', '回到上次会话时，不会自动发送消息或继续任务。', {
          new: '新建对话',
          resume: '上次会话',
          project: '最近打开的项目',
          history: '运行历史',
        }),
        select('submitKey', '发送消息', '输入法选词时，按 Enter 不会发送。', {
          enter: 'Enter 发送',
          ctrl: 'Ctrl + Enter 发送',
        }),
        toggle('suggestions', '显示快捷建议', '在输入框下方列出常用的修改示例。'),
        select(
          'notifications',
          '桌面通知',
          info?.notifications === false ? '当前系统不支持桌面通知。' : '仅在后台通知，不显示项目名和路径。',
          { off: '关闭', all: '所有完成的任务', attention: '失败或未达标' },
          info?.notifications === false,
        ),
      ],
    },
    { id: 'account', label: '模型与账号', items: rows },
    {
      id: 'iteration',
      label: '迭代策略',
      items: [
        select(
          'mode',
          '默认运行方式',
          p.localOnly ? '仅本地模式下，新对话从本地检查开始。' : '新对话的起始模式，可在输入框切换。',
          { pi: '自动', local: '本地检查', init: '生成配置' },
        ),
        select(
          'visualReview',
          '美术验收',
          '「先看实机版」由你判断画面好不好。「双盲评审」会调换新旧画面的顺序，让模型比较两次。仅评审和自动写回时固定用双盲。',
          { preview: '先看实机版', blind: '双盲评审' },
        ),
        number('rounds', '最大迭代轮数', '设为 0 时只评审，不改游戏。', 0, 20, '轮'),
        number(
          'patience',
          '连续无改善时停止',
          '连续几轮没有改善后，保留效果最好的一版。项目配置优先。',
          1,
          10,
          '轮',
        ),
        number(
          'budgetMinutes',
          '时间预算',
          '到时不再请求模型，已开始的复测会跑完。等你回复的时间不算在内。',
          1,
          1440,
          '分钟',
        ),
        number(
          'timeout',
          '无响应超时',
          '每次收到回复都会重新计时。首次等待时间在高档翻倍，超高和最高档为 3 倍，最长 1 小时。生图按每张计时。',
          1,
          3600,
          '秒',
        ),
      ],
    },
    {
      id: 'art',
      label: '美术与技能',
      items: [
        select(
          'imageMode',
          '整屏示意图',
          '自动模式下，小改通常不生图。大改先出设计稿，未通过检查就停在诊断这一步。生图模型在「模型与账号」里选。',
          strategies,
        ),
        toggle(
          'confirmImage',
          '每次生图前确认',
          '每次任务最多生成两张。开启后，每张都要你同意才会生成。使用 API 可能收费。',
          p.localOnly,
        ),
        {
          label: '默认美术指导',
          note: '第一次规划时使用，不会覆盖项目已有的风格设置。',
          stack: true,
          keywords: '风格 指令 提示词 风格卡',
          control: (
            <div className="guide">
              <textarea
                aria-label="默认美术指导"
                rows={4}
                placeholder="例如：保留木纹背景，选中的按钮加白边，特效别挡住分数。"
                maxLength={2000}
                value={p.artGuide}
                onChange={(e) => change({ artGuide: e.target.value })}
              />
              <small>{p.artGuide.length} / 2000</small>
            </div>
          ),
        },
        toggle('uiSkill', '小游戏 UI 设计', '调整按钮位置、文字大小和画面布局。'),
        toggle('feedbackSkill', '战斗与操作反馈', '调整按键响应、命中提示和受击表现。'),
        toggle('vfxSkill', '精细特效制作', '调整粒子、发光和材质效果。'),
        {
          label: '版本验收',
          note: '即使关闭所有技能，保留改动前也要实际运行游戏并复测。',
          control: (
            <span className="fixed-rule">
              <Check />
              始终启用
            </span>
          ),
        },
        ...skills,
      ],
    },
    {
      id: 'browser',
      label: '浏览器与回放',
      items: [
        select('browser', '测试浏览器', '可在「系统与诊断」检查浏览器能否启动和录像。', {
          chrome: 'Google Chrome',
          msedge: 'Microsoft Edge',
          chromium: 'Playwright Chromium',
        }),
        {
          label: '默认入口',
          note: '填写相对路径，例如 index.html。项目配置优先。',
          control: (
            <input
              type="text"
              aria-label="默认入口"
              value={p.entry}
              maxLength={120}
              onChange={(e) => change({ entry: e.target.value })}
            />
          ),
        },
        {
          label: '主视口',
          note: '首次规划和生成配置时的浏览器窗口尺寸。',
          keywords: '尺寸 宽度 高度 分辨率 竖屏 横屏',
          stack: true,
          control: <Viewport prefs={p} change={change} />,
        },
        toggle('smallScreen', '小屏复测', '自动规划时，把窗口宽高缩到 75%，减少动画后再测一次。'),
        toggle('reducedMotion', '减少游戏动画', '让游戏按系统的「减少动态效果」偏好运行。'),
        toggle('muted', '浏览器静音', '回放时不播放声音。录像始终静音。'),
        toggle('video', '录制实机视频', '保存 WebM 录像。关闭后仍会保存关键截图。'),
        number(
          'maxP95Ms',
          '帧间隔 P95 上限',
          '超过上限就不保留新版。测量包含录制耗时，留空不限。',
          0.01,
          10000,
          '毫秒',
        ),
      ],
    },
    {
      id: 'privacy',
      label: '隐私与数据',
      items: [
        toggle(
          'learnFromRuns',
          '跨项目实测经验',
          '在本机记录哪些改法通过了复测。关闭后不再记录或使用，已有统计可在「经验与技能」清空。',
        ),
        toggle('localOnly', '仅本地模式', '停用在线模型和账号登录。仍可检查首屏、回放游戏和生成配置。'),
        toggle(
          'confirmPi',
          '发送给模型前确认',
          '发送前显示接收方和要发送的内容。生图确认在「美术与技能」里单独设置。',
          p.localOnly,
        ),
        select(
          'writeMode',
          '游戏文件写入方式',
          '默认只改副本。手动采纳后可以撤销。自动写回需先授权，包含配套原画；原文件有其他改动时会停止。',
          {
            isolate: '只保留副本',
            review: '审阅后写回',
            direct: '通过后自动写回',
          },
        ),
        ...storage,
        number('maxCalls', '单任务模型调用上限', '读取技能后再次请求、复查和生图都计入次数。', 1, 500, '次'),
        number('reserveGB', '保留磁盘空间', '资料库所在磁盘空间不足时停止，不切换到其他盘。', 1, 500, 'GiB'),
        number(
          'reserveMB',
          '保留系统内存',
          '开始前检查可用内存。运行中连续三次低于此值就停止任务。',
          256,
          32768,
          'MiB',
        ),
        number(
          'cacheSlots',
          'Unity 缓存数量',
          '优先保留最近用过的 Library 文件夹。设为 0 停用缓存，旧缓存可在「整理空间」中清理。',
          0,
          12,
          '份',
        ),
        number(
          'evidenceDays',
          '复测附件保留时间',
          '整理空间时删除过期的截图和录像，报告用到的会保留。设为 0 不清理。',
          0,
          365,
          '天',
        ),
      ],
    },
    { id: 'tools', label: '系统与诊断', items: diagnostics },
  ]
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    preview(p)
  }, [p, preview])
  useEffect(() => {
    body.current?.scrollTo(0, 0)
  }, [page, search])
  const filter = search.trim().toLowerCase()
  const results = filter
    ? sections
        .map((group) => ({
          ...group,
          items: group.items.filter((item) =>
            [group.label, item.label, item.note, item.keywords].join(' ').toLowerCase().includes(filter),
          ),
        }))
        .filter((group) => group.items.length)
    : sections.filter((g) => g.id === page)
  const choosePage = (value: string) => {
    query('')
    go(value)
  }
  const apply = async () => {
    if (saving || working || authPending || !dirty) return
    const valid = preferencesSchema.safeParse(p)
    if (!valid.success) {
      const issue = valid.error.issues[0],
        key = String(issue.path[0])
      choosePage(['entry', 'width', 'height', 'maxP95Ms'].includes(key) ? 'browser' : 'iteration')
      report(validation[key] ?? issue.message)
      return
    }
    lock(true)
    try {
      await save(valid.data)
      close()
    } catch (e) {
      report(message(e))
      lock(false)
    }
  }
  const dismiss = () => {
    if (saving || updatingApi) return
    if (authPending) void api.respond(null)
    close()
  }
  return (
    <dialog
      className="preferences"
      aria-label="设置"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        if (search) query('')
        else dismiss()
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault()
          const editor = (e.target as HTMLElement).closest<HTMLFormElement>('form.api-editor')
          if (editor) editor.requestSubmit()
          else void apply()
        }
      }}
      onMouseDown={(e) => {
        if (e.target === dialog.current && !dirty) dismiss()
      }}
    >
      <div className="pref-shell">
        <div className="pref-menu">
          <h2>设置</h2>
          <label className="pref-search">
            <Search />
            <input
              aria-label="搜索设置"
              type="search"
              placeholder="搜索设置"
              value={search}
              onChange={(e) => query(e.target.value)}
            />
          </label>
          <nav aria-label="设置分类">
            {sections.map((g) => {
              const Icon = icons[g.id]
              return (
                <button
                  key={g.id}
                  aria-current={!filter && page === g.id ? 'page' : undefined}
                  onClick={() => choosePage(g.id)}
                >
                  <Icon />
                  {g.label}
                </button>
              )
            })}
          </nav>
          <div className="grow" />
          <button
            className="flat reset"
            onClick={() => {
              draft({ ...defaults })
              report('保存后恢复默认设置。账号、密钥和历史记录不变。')
            }}
          >
            <RotateCcw />
            恢复默认设置
          </button>
        </div>
        <div className="pref-main">
          <div className="row pref-head">
            <h2>{filter ? '搜索结果' : results[0]?.label}</h2>
            <div className="grow" />
            <button
              className="icon"
              aria-label="关闭设置"
              title="放弃未保存的设置"
              onClick={dismiss}
              disabled={updatingApi}
            >
              <X />
            </button>
          </div>
          <div className="pref-body" ref={body}>
            {results.length === 0 && (
              <div className="empty">
                <Search />
                <h3>未找到相关设置</h3>
                <button className="flat" onClick={() => query('')}>
                  清空搜索
                </button>
              </div>
            )}
            {results.map((g) => (
              <section key={g.id}>
                {!!filter && <h3>{g.label}</h3>}
                {g.items.map(({ label, note, control, stack }) => (
                  <div key={label} className={'pref-row' + (stack ? ' stacked' : '')}>
                    <div className="pref-copy">
                      <strong>{label}</strong>
                      {note && <small>{note}</small>}
                    </div>
                    <div className="pref-field">{control}</div>
                  </div>
                ))}
              </section>
            ))}
          </div>
          <div className="row pref-foot">
            <small role="status">
              {note ||
                (updatingApi
                  ? '正在更新 API 连接…'
                  : testing
                    ? '模型检测中…'
                    : authPending
                      ? '等待登录…'
                      : dirty
                        ? '尚有未保存的更改'
                        : '设置保存在本机')}
            </small>
            <div className="grow" />
            <button className="flat" disabled={saving || updatingApi} onClick={dismiss}>
              {dirty ? '取消' : '关闭'}
            </button>
            <button className="primary" disabled={!dirty || saving || working || authPending} onClick={apply}>
              {saving ? '正在保存…' : '保存更改'}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  )
}
