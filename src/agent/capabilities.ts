import type { Allowance } from './play-policy.js'
import type { Step } from './contracts.js'

type Ability = { purpose: string; cost: '低' | '中' | '高'; evidence: string; limit: string }
const tools = {
  consult: {
    purpose: '查询游戏档案与模块库',
    cost: '低',
    evidence: '设计、决策、失败、路线和实测证据',
    limit: '历史非当前结果',
  },
  analyze: {
    purpose: '检查本地 JS/TS 语法和直接导入、JSON 结构',
    cost: '低',
    evidence: '语法诊断和依赖线索',
    limit: '仅授权文件，不执行构建或类型检查',
  },
  read: { purpose: '读源码与配置', cost: '低', evidence: '授权文件片段', limit: '不证明运行结果' },
  search: { purpose: '查找实现与依赖', cost: '低', evidence: '路径和内容命中', limit: '只查授权目录' },
  inspect: {
    purpose: '检查入口和现有界面',
    cost: '中',
    evidence: '首屏、控件、场景和公开字段',
    limit: '首屏不能代表其他状态',
  },
  play: {
    purpose: '定点重放、比较路线或目标探索',
    cost: '中',
    evidence: '操作轨迹、时序、关键帧与状态变化',
    limit: '受 play 余额约束，不代表真人偏好',
  },
  review: {
    purpose: '独立视觉诊断',
    cost: '中',
    evidence: '采样画面可见问题',
    limit: '不判断未观察到的过程',
  },
  design: {
    purpose: '建立或重定美术方向',
    cost: '中',
    evidence: '风格卡和备选方向',
    limit: '不等同于修改布局',
  },
  concept: {
    purpose: '验证难以直接落地的视觉方向',
    cost: '高',
    evidence: '独立审核的设计参考或插画',
    limit: '不能替代游戏界面',
  },
  ask: { purpose: '解决用户取舍', cost: '低', evidence: '用户回答', limit: '能查明的事实自行核实' },
  experiment: {
    purpose: '选择当前目标、文件、方法与验收',
    cost: '高',
    evidence: '隔离版本、对照、复测、差异',
    limit: '不能降低已约定的验收要求',
  },
  trial: { purpose: '提交可运行候选', cost: '高', evidence: '独立验收与失败原因', limit: '仅限当前选定文件' },
  draft: {
    purpose: '在隔离工作稿中连续编辑或预览',
    cost: '低',
    evidence: '暂存源码，可选实机采样',
    limit: '未验收，不写入保留版',
  },
  replan: {
    purpose: '当前实验不能解决问题时返回规划',
    cost: '低',
    evidence: '已测结果和缺口',
    limit: '保留验证条件，放弃未完成草稿',
  },
  finish: { purpose: '交付调查、方案或说明缺口', cost: '低', evidence: '已有资料', limit: '不生成游戏版本' },
} satisfies Record<Step['tool'] | 'trial' | 'draft' | 'replan', Ability>

export type Limits = {
  create?: boolean
  play: Allowance
  canAsk: boolean
  canReview?: boolean
  canDesign: boolean
  canGenerate: boolean
  planningOnly: boolean
}
export function availableTools(limits: Limits, editing: boolean) {
  const { play, canAsk, canDesign, canGenerate, planningOnly } = limits
  const enabled: (keyof typeof tools)[] = ['search', 'read', 'analyze', 'inspect']
  if (limits.create) enabled.push('consult')
  if (play.probes || play.searches) enabled.push('play')
  if (play.review && (limits.canReview ?? play.probes > 0)) enabled.push('review')
  if (canAsk) enabled.push('ask')
  if (editing) enabled.push('draft', 'trial', 'replan')
  else {
    if (canDesign) enabled.push('design')
    if (canGenerate && !planningOnly) enabled.push('concept')
    if (!planningOnly) enabled.push('experiment')
    enabled.push('finish')
  }
  return enabled.map((tool) => ({ tool, ...tools[tool] }))
}
