import { z } from 'zod'
import { key } from '../core/review.js'
import type { Engine } from '../adapters/project.js'
import type { Issue, Edit, Evidence } from '../core/contracts.js'

// The only data that can cross a project boundary automatically are these
// enums. Neither model prose nor paths, states, probes or identifiers survive.
const topics = [
  'hit',
  'type',
  'visibility',
  'contrast',
  'state',
  'route',
  'text',
  'timing',
  'visual',
] as const
const methods = ['token', 'layout', 'logic', 'artwork', 'content', 'mixed'] as const
export const eventSchema = z.strictObject({
  engine: z.enum(['web', 'unity']),
  topic: z.enum(topics),
  method: z.enum(methods),
  result: z.enum(['verified', 'missed', 'regressed']),
})
export const maxEvents = 384
export const experienceSchema = z.array(eventSchema).max(maxEvents)
export type Experience = z.infer<typeof eventSchema>
type Topic = Experience['topic']
type Method = Experience['method']
export type Pattern = {
  title: string
  detail: string
  engine: Engine
  topic: Topic
  method: Method
  verified: number
  missed: number
  regressed: number
}
const methodLabel: Record<Method, string> = {
  token: '调整样式变量',
  layout: '调整界面布局',
  logic: '修改运行逻辑',
  artwork: '修改渲染表现',
  content: '调整内容或配置',
  mixed: '联动多类文件',
}
const guidance: Record<Topic, [string, string]> = {
  hit: ['操作区域', '同时验证触控区短边和实际命中，别只放大图标。'],
  type: ['文字可读性', '检查实际字号，并复测小屏下的换行与裁切。'],
  visibility: ['遮挡与越界', '核对可见边界、遮挡与操作入口，覆盖最窄视口。'],
  contrast: ['对比度', '分别核对文字前景和实际合成底色。'],
  state: ['玩法状态', '用相同输入检查目标状态字段与无关字段，重复回放；截图不能代替状态断言。'],
  route: ['场景切换', '复现进入和返回路径，核对目标场景或新出现的组件。'],
  text: ['文案', '同时确认文字内容与完整可见性。'],
  timing: [
    '采样时序',
    '固定视口、操作与采样条件，复测帧间隔或输入至状态变化的观测时间，避免把单次波动当成优化。',
  ],
  visual: ['画面评审', '覆盖主要交互状态，对同一步骤做双顺序评审，不牺牲操作与状态。'],
}
const metrics = new Map<string, Topic>([
  ['size', 'hit'],
  ['width', 'hit'],
  ['height', 'hit'],
  ['ready', 'hit'],
  ['font', 'type'],
  ['contrast', 'contrast'],
  ['clipped', 'visibility'],
  ['hidden', 'visibility'],
  ['occluded', 'visibility'],
  ['state', 'state'],
  ['text', 'text'],
  ['scene', 'route'],
  ['component', 'route'],
  ['p95', 'timing'],
  ['response_ms', 'timing'],
  ['visual', 'visual'],
])
function topicOf(i: Issue) {
  return metrics.get(i.kind.replace(/^target:/, ''))
}
function methodOf(edits: Edit[]): Method {
  const kinds = new Set<Method>()
  for (const e of edits) {
    if (/\.(css|uss)$/i.test(e.path) && /--[\w-]+\s*:/.test(e.before)) kinds.add('token')
    else if (/\.(css|uss|uxml|html|prefab|unity)$/i.test(e.path)) kinds.add('layout')
    else if (/\.(cs|m?js|ts)$/i.test(e.path)) kinds.add('logic')
    else if (/\.(svg|shader|cginc|hlsl|mat)$/i.test(e.path)) kinds.add('artwork')
    else kinds.add('content')
  }
  return kinds.size === 1 ? [...kinds][0] : 'mixed'
}

// One vote per topic per trial. A rejection is not necessarily a regression;
// infrastructure failures, invalid edits and user redirects are not examples.
export function trialEvents(
  engine: Engine,
  edits: Edit[],
  best: Evidence,
  next: Evidence,
  kept: boolean,
): Experience[] {
  if (
    !edits.length ||
    !next.captures.length ||
    next.errors.length ||
    next.captures.some((c) => c.errors.length || !c.frames.length)
  )
    return []
  const before = new Map(best.issues.map((i) => [key(i), i]))
  const after = new Map(next.issues.map((i) => [key(i), i]))
  const changes = new Map<Topic, Experience['result']>()
  for (const issue of best.issues) {
    const topic = topicOf(issue)
    if (!topic || topic === 'visual') continue
    const remaining = after.get(key(issue))
    if (kept && !remaining) changes.set(topic, 'verified')
    if (!kept && remaining) changes.set(topic, 'missed')
  }
  if (!kept)
    for (const issue of next.issues) {
      const topic = topicOf(issue)
      if (!topic || topic === 'visual') continue
      const prior = before.get(key(issue))
      if (!prior || (issue.shortfall ?? 0) > (prior.shortfall ?? 0) + 1e-6) changes.set(topic, 'regressed')
    }
  if (next.visual.judgments?.length && next.visual.preference === 'candidate' && kept)
    changes.set('visual', 'verified')
  if (!kept && next.visual.judgments?.length && next.visual.loss) changes.set('visual', 'regressed')
  const method = methodOf(edits)
  return [...changes].map(([topic, result]) => ({ engine, topic, method, result }))
}

export function patterns(events: Experience[]): Pattern[] {
  const groups = new Map<string, Pattern>()
  for (const event of events) {
    const { engine, topic, method } = event
    const groupKey = [engine, topic, method].join(':')
    const [label, detail] = guidance[topic]
    const group = groups.get(groupKey) ?? {
      engine,
      topic,
      method,
      title: label + ' · ' + methodLabel[method],
      detail,
      verified: 0,
      missed: 0,
      regressed: 0,
    }
    group[event.result]++
    groups.set(groupKey, group)
  }
  return [...groups.values()].sort(
    (a, b) => b.regressed + b.verified + b.missed - a.regressed - a.verified - a.missed,
  )
}

export function recall(events: Experience[], engine: Engine, evidence: string[]) {
  // Only observed issue kinds and the current verification contract select lessons.
  // Before evidence exists the planner can still see a bounded anonymous inventory.
  const problems = new Set(evidence.map((name) => metrics.get(name.replace(/^target:/, ''))))
  return patterns(events)
    .filter((p) => engine !== 'unity' || p.topic !== 'contrast')
    .filter((p) => problems.has(p.topic))
    .sort((a, b) => Number(b.engine === engine) - Number(a.engine === engine))
    .slice(0, 4)
    .map((p) => {
      const limit =
        p.regressed + p.missed >= p.verified ? '先排查失败原因，不照搬。' : '可优先验证，不能推断因果。'
      return (
        (p.engine === 'web' ? 'Web' : 'Unity') +
        ' · ' +
        p.title +
        '：复测解决 ' +
        p.verified +
        '，未解决 ' +
        p.missed +
        '，退步 ' +
        p.regressed +
        '。' +
        limit +
        p.detail
      )
    })
}
