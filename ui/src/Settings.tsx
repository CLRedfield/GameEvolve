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
  const { rows, authPending, testing } = useAccounts({
    models,
    refresh,
    selected: p.selectedModel,
    thinking: p.thinking,
    imageService: p.imageService,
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
        select('startup', '启动页面', '可以直接回到最近一次会话，不会自动发送消息或运行任务。', {
          new: '新建对话',
          resume: '上次会话',
          project: '最近打开的项目',
          history: '运行历史',
        }),
        select('submitKey', '发送消息', '使用中文输入法选词时不会误提交。', {
          enter: 'Enter 发送',
          ctrl: 'Ctrl + Enter 发送',
        }),
        toggle('suggestions', '显示快捷建议', '在输入框下方显示美术、玩法和反馈建议。'),
        select(
          'notifications',
          '桌面通知',
          info?.notifications === false
            ? '当前系统不支持桌面通知。'
            : '仅在窗口处于后台时通知，不包含项目名和路径。',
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
          p.localOnly ? '已启用仅本地模式。新对话默认改用本地检查。' : '适用于新建对话，可在任务中临时切换。',
          { pi: '自动', local: '本地检查', init: '生成配置' },
        ),
        select(
          'visualReview',
          '美术验收',
          '先看实机版：复测操作和指标后把新版交给你判断。双盲评审：交换画面顺序，让模型独立比较两次。仅评审和自动写回始终使用双盲模式。',
          { preview: '先看实机版', blind: '双盲评审' },
        ),
        number('rounds', '最大迭代轮数', '0 仅评审，不提交候选。可设置 0–20 轮。', 0, 20, '轮'),
        number('patience', '连续无改善时停止', '提前停止并保留最佳版本。载入配置时以项目为准。', 1, 10, '轮'),
        number(
          'budgetMinutes',
          '时间预算',
          '到时停止模型请求，不打断正在进行的复测。等待你回答的时间不计入预算。留空不限。',
          1,
          1440,
          '分钟',
        ),
        number(
          'timeout',
          '无响应超时',
          '模型有输出就重新计时。高、超高和最高思考首段分别可等 2、3、3 倍，最多 1 小时。生图仍按单次计时。',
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
          '整屏示意图 · ImageGen',
          '自动：美术大改先用 ImageGen 出稿并按稿复测，同方向复用。大改无合格稿时保留现场，不降级成无图改版。小改默认不出图。生图通道在「模型与账号」设置。',
          strategies,
        ),
        toggle(
          'confirmImage',
          '每次生图前确认',
          '默认自动生成首稿，再视需要修正一次或用订阅补全无字场景，合计最多两张。打开后逐张询问。手选计费通道可能产生费用。',
          p.localOnly,
        ),
        {
          label: '默认美术指导',
          note: '用于首次 Pi 规划。项目已有风格卡时不覆盖，玩家反馈仍可单独填写。',
          stack: true,
          keywords: '风格 指令 提示词 风格卡',
          control: (
            <div className="guide">
              <textarea
                aria-label="默认美术指导"
                rows={4}
                placeholder="例如：保留场景原有材质。交互状态除了颜色，还要用轮廓区分。特效不能遮住数值。"
                maxLength={2000}
                value={p.artGuide}
                onChange={(e) => change({ artGuide: e.target.value })}
              />
              <small>{p.artGuide.length} / 2000</small>
            </div>
          ),
        },
        toggle('uiSkill', '小游戏 UI 设计', 'mini-game-design · 为界面布局、信息层级和示意图提供指导。'),
        toggle('feedbackSkill', '战斗与操作反馈', 'combat-feedback · 约束响应时机、演出层级和反馈节奏。'),
        toggle('vfxSkill', '精细特效制作', 'fine-vfx-production · 粒子、光效、材质与演出分层。'),
        {
          label: '版本验收',
          note: '保留改动前要实机复测。先看实机版由你判断观感；双盲评审还会交换顺序比较两次。关闭技能不会关闭验收。',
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
        select('browser', '测试浏览器', '可在「系统与诊断」验证浏览器和录制组件。', {
          chrome: 'Google Chrome',
          msedge: 'Microsoft Edge',
          chromium: 'Playwright Chromium',
        }),
        {
          label: '默认入口',
          note: '相对于游戏发布目录。已有配置优先。',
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
          note: '首次规划与生成配置时使用。',
          keywords: '尺寸 宽度 高度 分辨率 竖屏 横屏',
          stack: true,
          control: <Viewport prefs={p} change={change} />,
        },
        toggle('smallScreen', '附加小屏复测', 'Pi 自动规划时，在 75% 尺寸下追加低动态对照。'),
        toggle('reducedMotion', '主视口减少动态', '模拟游戏玩家的减少动态偏好。'),
        toggle('muted', '浏览器静音', '控制实机回放时的音频输出，录像始终无音轨。'),
        toggle('video', '录制实机视频', '保存 WebM 供人工复核。关闭后仍保留关键帧。'),
        number(
          'maxP95Ms',
          '帧间隔 P95 上限',
          '超标会阻止晋级。包含采集开销，不代表真机帧率。留空不限。',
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
          '在本机按引擎、问题和改动类别统计复测结果。关闭后停止积累和引用，可在「经验与技能」中清空。',
        ),
        toggle('localOnly', '仅本地模式', '不登录、不调用在线模型。可以直接检查首屏、按配置回放和生成配置。'),
        toggle(
          'confirmPi',
          '发送给模型前确认',
          '启动 Pi 任务和发送消息前确认数据范围和提供方。生图确认可在「美术与技能」单独设置。',
          p.localOnly,
        ),
        select(
          'writeMode',
          '游戏文件写入方式',
          '默认只改副本。验收通过后点「采纳并试玩」写入原工程，可撤销。自动写回需先授权当前工程，包含配套原画；发现外部修改就停止。',
          {
            isolate: '只保留副本',
            review: '审阅后写回',
            direct: '通过后自动写回',
          },
        ),
        ...storage,
        number('maxCalls', '单任务模型调用上限', '包括补读技能后的继续请求、复核和图像生成。', 1, 500, '次'),
        number('reserveGB', '保留磁盘空间', 'D 盘可用空间不足时停止，不切换到其他盘。', 1, 500, 'GiB'),
        number(
          'reserveMB',
          '保留系统内存',
          '启动时检查，运行中连续三次低于阈值会停止任务。不是应用内存上限。',
          256,
          32768,
          'MiB',
        ),
        number(
          'cacheSlots',
          'Unity 缓存数量',
          '按最近使用顺序保留 Library。0 表示不再使用缓存，可单独整理旧缓存。',
          0,
          12,
          '份',
        ),
        number(
          'evidenceDays',
          '复测附件保留时间',
          '到期后可移除探索和重复回放的图片、录像。保留报告引用的证据；0 表示不清理。',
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
    if (saving) return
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
          void apply()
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
              report('已恢复默认草稿，保存后生效。账号和历史不变。')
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
            <button className="icon" aria-label="关闭设置" title="放弃未保存的设置" onClick={dismiss}>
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
                (testing
                  ? '模型检测中…'
                  : authPending
                    ? '等待浏览器授权…'
                    : dirty
                      ? '尚有未保存的更改'
                      : '偏好设置保存在此设备')}
            </small>
            <div className="grow" />
            <button className="flat" disabled={saving} onClick={dismiss}>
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
