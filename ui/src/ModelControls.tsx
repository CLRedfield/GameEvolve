import {
  MessagesSquare,
  ListChecks,
  ScanEye,
  MonitorCheck,
  FileJson,
  Sparkles,
  Waypoints,
  Brain,
  ChevronDown,
  Image,
  type LucideIcon,
  Cpu,
  Gamepad2,
} from 'lucide-react'
import { playModes, playModeFor, type PlayMode } from '../../src/agent/play-policy.js'
import type { ReactNode } from 'react'
import {
  automaticThinking,
  isApiConnection,
  modelKey,
  thinkingLabels,
  type ModelControls as Controls,
  type Thinking,
} from '../../src/model-controls.js'
import type { Preferences } from '../../src/desktop/preferences.js'
import type { Model, Task } from './common.js'
import { strategies } from './ImageService.js'
import './model-controls.css'

export const selectable = (m: Model) => m.vision || isApiConnection(m.provider)

export function chosenModel(models: Model[], selected: string) {
  return models.find((m) => selectable(m) && (selected ? m.provider + ':' + m.id === selected : m.automatic))
}

export function controlsFor(task: Task, prefs: Preferences, models: Model[], continuing: boolean): Controls {
  const pinned = (continuing && task.mode === 'pi') || !!task.model || task.subscriptionOnly !== undefined
  const selectedModel = pinned ? modelKey(task) : prefs.selectedModel
  return {
    selectedModel,
    subscriptionOnly:
      task.subscriptionOnly ?? (!selectedModel || chosenModel(models, selectedModel)?.subscription),
    thinking: task.thinking ?? prefs.thinking,
    visualReview: prefs.writeMode === 'direct' ? 'blind' : (task.visualReview ?? prefs.visualReview),
    imageMode: continuing && prefs.imageMode === 'off' ? 'off' : (task.imageMode ?? prefs.imageMode),
  }
}

export function controlsError(value: Controls, models: Model[], textChat = false) {
  const model = chosenModel(models, value.selectedModel)
  if (!model)
    return value.selectedModel
      ? '所选模型不可用，请重新选择或在「模型与账号」检查连接。'
      : '「自动」只用 OpenAI 订阅。请登录 ChatGPT，或选择 API 或 Gemini 模型。'
  if (!model.vision && !textChat) return '这个模型只支持文字聊天。发送图片或处理项目需要能看图的模型。'
  if (value.subscriptionOnly && !model.subscription)
    return '所选模型已不再使用订阅。请重新登录或手动选择计费模型。'
  if (value.thinking !== 'auto' && !model.levels.includes(value.thinking))
    return '此模型不支持所选思考强度，请选择其他档位。'
}

export function changeModel(models: Model[], selectedModel: string, thinking: Thinking) {
  const model = chosenModel(models, selectedModel)
  return {
    selectedModel,
    subscriptionOnly: !selectedModel || !!model?.subscription,
    thinking: thinking === 'auto' || model?.levels.includes(thinking) ? thinking : ('auto' as const),
  }
}

export function ModelOptions({ models, selected }: { models: Model[]; selected: string }) {
  const automatic = chosenModel(models, '')
  return (
    <>
      <option value="">自动 · 仅订阅{automatic ? ' · ' + automatic.name : ''}</option>
      {selected && !chosenModel(models, selected) && (
        <option value={selected} disabled>
          {selected} · 不可用
        </option>
      )}
      {models.filter(selectable).map((m) => (
        <option value={m.provider + ':' + m.id} key={m.provider + ':' + m.id}>
          {m.name}
          {!isApiConnection(m.provider) && ' · ' + m.provider} · {m.subscription ? '订阅' : 'API 计费'}
          {!m.vision && ' · 仅文字'}
        </option>
      ))}
    </>
  )
}

export function ThinkingOptions({ model, value }: { model?: Model; value: Thinking }) {
  const levels = model?.levels ?? []
  return (
    <>
      <option value="auto">自动{model && ' · ' + thinkingLabels[automaticThinking(levels)]}</option>
      {value !== 'auto' && !levels.includes(value) && (
        <option value={value} disabled>
          {thinkingLabels[value]} · 不可用
        </option>
      )}
      {levels.map((level) => (
        <option value={level} key={level}>
          {thinkingLabels[level]} · {level}
        </option>
      ))}
    </>
  )
}

const strategiesForAgent = {
  auto: ['智能判断', '只在关键取舍不明确时询问'],
  direct: ['直接执行', '小事自行决定，减少追问'],
  grill: ['先问清楚', '通过追问澄清设计，再动手'],
  plan: ['先规划', '只调查和制定方案，不改项目'],
} as const
export const strategyName = (value: Task['strategy']) => strategiesForAgent[value ?? 'auto'][0]

export type SendMode = 'pi' | 'create' | 'chat' | 'plan' | 'review' | 'local' | 'init'
const modes = {
  pi: ['自动', '按需调查、试玩和修改', Sparkles],
  create: ['创造游戏', '从构想出发，策划、制作并分阶段试玩', Gamepad2],
  chat: ['仅聊天', '不读取或运行游戏', MessagesSquare],
  plan: ['先规划', '调查后给方案，不改游戏', ListChecks],
  review: ['仅评审', '回放并指出问题，不改游戏', ScanEye],
  local: ['本地检查', '不使用在线模型', MonitorCheck],
  init: ['生成配置', '只采集首屏和回放设置', FileJson],
} as const
export function ModePicker({
  value,
  onChange,
  localOnly,
  initial,
  disabled,
}: {
  value: SendMode
  onChange: (mode: SendMode) => void
  localOnly: boolean
  initial?: boolean
  disabled?: boolean
}) {
  const [text, title, icon] = modes[value]
  return (
    <Picker
      icon={icon}
      label="发送方式"
      value={value}
      text={text}
      title={title}
      disabled={disabled}
      onChange={(next) => onChange(next as SendMode)}
    >
      {Object.entries(modes).map(
        ([mode, [label, detail]]) =>
          (!localOnly || mode === 'init' || mode === 'local') &&
          (initial || mode !== 'init') && (
            <option value={mode} key={mode}>
              {label} · {detail}
            </option>
          ),
      )}
    </Picker>
  )
}

export function Strategy({
  value = 'auto',
  set,
  disabled,
}: {
  value?: Task['strategy']
  set: (v: NonNullable<Task['strategy']>) => void
  disabled?: boolean
}) {
  const [text, title] = strategiesForAgent[value]
  return (
    <Picker
      icon={Waypoints}
      label="协作方式"
      title={title}
      value={value}
      text={text}
      disabled={disabled}
      onChange={(v) => set(v as NonNullable<Task['strategy']>)}
    >
      {Object.entries(strategiesForAgent).map(([v, [label, detail]]) => (
        <option key={v} value={v}>
          {label} · {detail}
        </option>
      ))}
    </Picker>
  )
}

export function PlayControl({
  value = 'auto',
  request,
  set,
  disabled,
  compact,
}: {
  value?: PlayMode
  request?: string
  set: (value: PlayMode) => void
  disabled?: boolean
  compact?: boolean
}) {
  const effective = playModeFor(value, request)
  if (compact && effective === 'auto') return null
  const [name, title] = playModes[effective]
  return (
    <Picker
      icon={Gamepad2}
      label="本次自主试玩"
      title={title + '。不影响正式验收。'}
      value={value}
      text={effective === value ? name : name + ' · 按指令'}
      disabled={disabled}
      onChange={(next) => set(next as PlayMode)}
    >
      {Object.entries(playModes).map(([key, [label, detail]]) => (
        <option key={key} value={key}>
          {label} · {detail}
        </option>
      ))}
    </Picker>
  )
}

function Picker({
  icon: Icon,
  label,
  title,
  value,
  text,
  onChange,
  children,
  disabled,
}: {
  icon: LucideIcon
  label: string
  title: string
  value: string
  text: string
  onChange: (next: string) => void
  children: ReactNode
  disabled?: boolean
}) {
  return (
    <span className="model-picker" title={title}>
      <Icon />
      <span>{text}</span>
      <ChevronDown />
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        {children}
      </select>
    </span>
  )
}

export function ArtReview({
  value,
  set,
  direct,
}: {
  value: Preferences['visualReview']
  set: (review: Preferences['visualReview']) => void
  direct: boolean
}) {
  const strict = direct || value === 'blind'
  return (
    <Picker
      icon={ScanEye}
      label="美术验收"
      value={strict ? 'blind' : 'preview'}
      text={strict ? '双盲评审' : '先看实机版'}
      title={
        direct
          ? '自动写回必须通过双盲评审'
          : strict
            ? '交换画面顺序，两次独立评审一致才保留新版'
            : '保留可玩的副本。生成设计稿时会核对实机还原度，最终审美由你决定。'
      }
      disabled={direct}
      onChange={(v) => set(v as Preferences['visualReview'])}
    >
      <option value="preview">先看实机版 · 有设计稿时自动对稿</option>
      <option value="blind">双盲评审 · 由模型筛选画面</option>
    </Picker>
  )
}

export function ImageMode({
  value,
  set,
  disabled,
}: {
  value: Preferences['imageMode']
  set: (mode: Preferences['imageMode']) => void
  disabled?: boolean
}) {
  return (
    <Picker
      icon={Image}
      label="示意图策略"
      title={disabled ? '当前任务的队列遵循设置中的「不生成」' : '示意图：' + strategies[value]}
      value={value}
      text={'示意图 · ' + { auto: '自动', always: '必需', off: '关' }[value]}
      onChange={(next) => set(next as Preferences['imageMode'])}
      disabled={disabled}
    >
      {Object.entries(strategies).map(([key, label]) => (
        <option value={key} key={key}>
          {label}
        </option>
      ))}
    </Picker>
  )
}

export function ModelControls({
  models,
  value,
  set,
  connect,
  textChat,
}: {
  models: Model[]
  value: Controls
  set: (controls: Controls) => void
  connect?: () => void
  textChat?: boolean
}) {
  const { selectedModel, thinking } = value
  const model = chosenModel(models, selectedModel)
  const level = thinking === 'auto' && model ? automaticThinking(model.levels) : thinking
  const billing = model && !model.subscription
  const error = controlsError(value, models, textChat)
  return (
    <div className="model-controls" data-warning={!!error || !!billing}>
      {connect && !models.some(selectable) ? (
        <button className="flat" onClick={connect} title="添加 API 或登录订阅账号">
          <Cpu /> 连接模型
        </button>
      ) : (
        <Picker
          icon={Cpu}
          label="选择模型"
          title={
            error ||
            (model && isApiConnection(model.provider) ? model.name : model?.provider + ' / ' + model?.id) +
              (billing ? ' · API 计费' : ' · 订阅')
          }
          value={selectedModel}
          text={
            (billing ? 'API · ' : !selectedModel ? '自动 · ' : '') +
            (model?.name || (selectedModel ? '模型不可用' : '选择模型'))
          }
          onChange={(next) => set({ ...value, ...changeModel(models, next, thinking) })}
        >
          <ModelOptions models={models} selected={selectedModel} />
        </Picker>
      )}
      {model && (
        <Picker
          icon={Brain}
          label="思考强度"
          title={
            !model
              ? '连接视觉模型后可选择思考强度'
              : '思考强度：' +
                thinkingLabels[thinking] +
                (model && thinking === 'auto' ? '（' + thinkingLabels[level] + '）' : '')
          }
          value={thinking}
          text={'思考：' + thinkingLabels[thinking]}
          onChange={(next) => set({ ...value, thinking: next as Thinking })}
          disabled={!model}
        >
          <ThinkingOptions model={model} value={thinking} />
        </Picker>
      )}
    </div>
  )
}
