import { z } from 'zod'
import { modelControlsSchema } from '../model-controls.js'
import { CriteriaSchema } from '../core/targets.js'
import { fieldName } from './tours.js'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const count = z.int().nonnegative()
const name = z.string().trim().min(1).max(120)
const step = z.strictObject({
  kind: z.enum(['check', 'improve']),
  instruction: z.string().trim().min(1).max(600),
  rounds: z.int().min(0).max(10),
  review: z.boolean(),
})
const target = z.strictObject({
  scenario: name,
  step: name,
  field: fieldName,
  op: z.enum(['eq', 'gte', 'lte']),
  value: z.union([z.boolean(), z.number(), z.string().max(200)]),
})
export const producerPlan = z
  .strictObject({
    goal: z.string().trim().min(1).max(600),
    minutes: z.int().min(1).max(1440),
    maxCalls: count.max(500),
    model: modelControlsSchema.shape.selectedModel,
    steps: z.array(step).max(6),
    minChecks: count.max(100000),
    bothOutcomes: z.boolean().optional(),
    target: target.optional(),
  })
  .superRefine((plan, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
    const edits = plan.steps.filter((s) => s.kind === 'improve')
    if (plan.steps.some((s) => (s.kind === 'check') !== (s.rounds === 0)))
      fail('改进需要 1–10 轮，本地回归只能是 0 轮。')
    if (edits.length) {
      if (!plan.model || plan.maxCalls < edits.length) fail('请指定订阅模型，并为每个改进阶段留出调用额度。')
    } else if (plan.model || plan.maxCalls) fail('纯本地计划不能携带模型授权。')
    if (!plan.minChecks && !plan.target) fail('交付至少要有一条状态或文案断言，也可以指定一个实测目标。')
    if (plan.target && plan.target.op !== 'eq' && typeof plan.target.value !== 'number')
      fail('范围比较需要数值目标。')
  })
export type ProducerPlan = z.infer<typeof producerPlan>
export type Milestone = z.infer<typeof step>
export function stageAt(plan: ProducerPlan, index: number) {
  if (index === plan.steps.length)
    return { kind: 'delivery' as const, instruction: '独立复测与交付', rounds: 0, review: true }
  if (!plan.steps[index]) throw Error('制作计划的阶段不存在。')
  return plan.steps[index]
}
export const stageLabels = { check: '本地回归', improve: '模型改进', delivery: '交付验收' }
export const phaseLabels = {
  running: '执行中',
  hold: '已暂停',
  blocked: '未通过',
  review: '等你验收',
  accepted: '已通过',
  retried: '已重做',
  delivered: '已验收',
  cancelled: '已终止',
}
export function targetText(rule: ProducerPlan['target']) {
  if (!rule) return ''
  const op = { eq: '=', gte: '≥', lte: '≤' }[rule.op]
  return [rule.scenario, rule.step, rule.field + ' ' + op + ' ' + JSON.stringify(rule.value)].join(' / ')
}

const source = z.strictObject({ id: z.string().uuid(), digest: hash, recipe: hash })
export type ProducerInput = z.infer<typeof source>
export const proofSchema = source.extend({
  scenes: count.positive(),
  steps: count.positive(),
  checks: count,
  files: count,
  repeats: count.max(2),
  netFiles: count.optional(),
  contract: CriteriaSchema.optional(),
  observation: z.string().max(240).optional(),
})
export type Proof = z.infer<typeof proofSchema>
const note = z.string().trim().min(1).max(500)
export const producerAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['hold', 'unhold', 'resume', 'cancel']) }),
  z.strictObject({ kind: z.enum(['approve', 'retry']), note }),
])
export type ProducerAction = z.infer<typeof producerAction>
// One attempt is one immutable job in the branch history. No future work is
// represented by a queued prompt; the cursor always points at a real input.
export const episodeSchema = z
  .strictObject({
    run: z.string().uuid(),
    plan: producerPlan,
    index: count.max(6),
    input: source,
    phase: z.enum(['running', 'hold', 'blocked', 'review', 'accepted', 'retried', 'delivered', 'cancelled']),
    calls: count.max(500),
    spentMs: count,
    reservedMs: count.optional(),
    pause: z.boolean().optional(),
    proof: proofSchema.optional(),
    reason: z.string().max(900).optional(),
    note: note.optional(),
    revision: note.optional(),
  })
  .refine((e) => e.index <= e.plan.steps.length && e.calls <= e.plan.maxCalls)
export type Episode = z.infer<typeof episodeSchema>
export function initialEpisode(run: string, plan: ProducerPlan, input: ProducerInput): Episode {
  return episodeSchema.parse({ run, plan, index: 0, input, phase: 'running', calls: 0, spentMs: 0 })
}
export function remainingTime(e: Episode) {
  return Math.max(0, e.plan.minutes * 60000 - e.spentMs)
}
export function stageLimit(e: Episode) {
  if (stageAt(e.plan, e.index).kind !== 'improve') return 0
  // An early stage may not spend the very last attempts of all later stages.
  const reserved = e.plan.steps.slice(e.index + 1).filter((s) => s.kind === 'improve').length
  return Math.max(0, e.plan.maxCalls - e.calls - reserved)
}
export function interruptEpisode(e: Episode, reason: string): Episode {
  return {
    ...e,
    phase: 'blocked',
    reason: reason.slice(0, 900),
    pause: undefined,
    spentMs: Math.max(e.spentMs, e.reservedMs ?? 0),
    reservedMs: undefined,
  }
}
export function finishEpisode(e: Episode, proof?: Proof, failure?: string): Episode {
  if (failure || !proof || !remainingTime(e))
    return interruptEpisode(e, failure || (!remainingTime(e) ? '制作时间已用完。' : '没有可复核的保存点。'))
  const review = stageAt(e.plan, e.index).review
  return { ...e, proof, phase: review ? 'review' : e.pause ? 'hold' : 'accepted', pause: undefined }
}
// A failed or rejected attempt starts again from its own *input*. Only
// approved evidence may become the source of another milestone.
export function nextEpisode(e: Episode, revision?: string): Episode {
  const retry = revision !== undefined
  if (
    retry
      ? !['review', 'blocked', 'hold'].includes(e.phase)
      : !['accepted', 'hold', 'review'].includes(e.phase) || !e.proof || e.index === e.plan.steps.length
  )
    throw Error('阶段已变化，请重新打开制作计划。')
  const { id, digest, recipe } = retry ? e.input : e.proof!
  const next: Episode = {
    run: e.run,
    plan: e.plan,
    input: { id, digest, recipe },
    index: e.index + (retry ? 0 : 1),
    phase: 'running',
    calls: e.calls,
    spentMs: e.spentMs,
    revision,
  }
  if (!remainingTime(next)) throw Error('制作时间已用完，请从保留版创建新计划。')
  if (stageAt(next.plan, next.index).kind === 'improve' && !stageLimit(next))
    throw Error('本阶段没有剩余的模型调用额度。')
  return next
}
