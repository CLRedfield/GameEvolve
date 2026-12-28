import { z } from 'zod'
import { fieldName } from './tours.js'

const key = z.string().min(1).max(130)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const sample = z.number().min(-1e12).max(1e12)
export const labPlan = z
  .strictObject({
    question: z.string().trim().min(1).max(180),
    view: key,
    choices: z.array(key).min(2).max(4),
    // This is a blocked comparison: each strategy sees each seed once.
    series: z
      .string()
      .trim()
      .regex(/^[\w-]{1,36}$/),
    training: z.int().min(2).max(12),
    holdout: z.int().min(2).max(8),
    metric: z.enum(['win', 'value', 'distance']),
    field: fieldName.optional(),
    target: sample.optional(),
    direction: z.enum(['higher', 'lower']),
    margin: sample.nonnegative(),
  })
  .superRefine((v, ctx) => {
    const invalid = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (new Set(v.choices).size !== v.choices.length) invalid('请选择不同的操作路线。')
    if ((v.training + v.holdout) * v.choices.length > 48) invalid('本次最多 48 局，请减少策略或种子数。')
    if (v.metric !== 'win' && !v.field) invalid('请提供数值状态字段。')
    if (v.metric === 'win' && v.margin > 100) invalid('胜率差不能大于 100 个百分点。')
    if (v.metric === 'distance' && (v.target === undefined || v.direction !== 'lower'))
      invalid('请提供目标数值，距离按越小越好比较。')
  })
export type LabPlan = z.infer<typeof labPlan>
export type RouteOption = {
  key: string
  label: string
  steps: number
  width: number
  height: number
  disabled?: string
}
export type LabOptions = { routes: RouteOption[]; fields: string[] }
export type Split = 'training' | 'holdout'
export function seeds(plan: LabPlan) {
  return (['training', 'holdout'] as const).flatMap((split) =>
    Array.from({ length: plan[split] }, (_, n) => ({
      split,
      seed: plan.series + '-' + (split === 'training' ? 'A' : 'B') + '-' + (n + 1),
    })),
  )
}
export const trial = z.strictObject({
  seed: z.string().min(1).max(56),
  split: z.enum(['training', 'holdout']),
  strategy: z.int().min(0).max(3),
  steps: z.int().nonnegative(),
  at: z.int().positive().optional(),
  result: z.enum(['win', 'loss', 'unknown', 'error', 'drift']),
  value: z.number().min(-2e12).max(2e12).optional(),
  reason: z.string().max(200).optional(),
  rechecked: z.boolean(),
})
export type Trial = z.infer<typeof trial>
const experiment = z.strictObject({
  plan: labPlan,
  digest: hash,
  id: hash,
  time: z.int().positive(),
  view: z.strictObject({ name: key, width: z.int().positive(), height: z.int().positive() }),
  strategies: z
    .array(z.strictObject({ label: z.string().max(170), fingerprint: hash }))
    .min(2)
    .max(4),
  trials: z.array(trial).max(48),
})
export const experimentSchema = experiment.refine((r) => {
  const ids = seeds(r.plan)
  const n = r.plan.choices.length
  return (
    r.strategies.length === n &&
    r.trials.length === n * ids.length &&
    r.trials.every((s, i) => {
      const { split, seed } = ids[Math.floor(i / n)]
      if (s.seed !== seed || s.split !== split || s.strategy !== i % n) return false
      const row = Math.floor(i / n)
      if (s.rechecked !== (row === 0 || row === r.plan.training)) return false
      const invalid = ['error', 'drift'].includes(s.result)
      if (!invalid && (!s.at || s.at !== s.steps)) return false
      if (invalid !== !!s.reason || invalid !== (s.value === undefined)) return false
      return (
        r.plan.metric !== 'win' ||
        invalid ||
        (s.result === 'win' ? s.value === 100 : s.result === 'loss' && s.value === 0)
      )
    })
  )
}, '样本和实验设计不一致。')
export type Experiment = z.infer<typeof experimentSchema>
export const metricTitle = (plan: LabPlan) =>
  plan.metric === 'win'
    ? '胜率（%）'
    : plan.metric === 'value'
      ? plan.field!
      : plan.field + ' 距 ' + plan.target + ' 的偏差'
export const outcomeText = { win: '胜', loss: '负', unknown: '未识别结局', error: '无效', drift: '漂移' }
export const splitLabel = { training: '探索组', holdout: '留出组' }
export const letter = (i: number) => String.fromCharCode(65 + i)
const mean = (values: number[]) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined
export function summary(r: Experiment, split: Split, strategy: number) {
  const group = r.trials.filter((t) => t.split === split)
  const own = group.filter((t) => t.strategy === strategy)
  const values = own.flatMap((t) => (t.value === undefined ? [] : [t.value]))
  const pairs = own.flatMap((t) => {
    const base = group.find((x) => x.seed === t.seed && !x.strategy)
    if (base?.value === undefined || t.value === undefined) return []
    return [(base.value - t.value) * (r.plan.direction === 'higher' ? 1 : -1)]
  })
  const delta = mean(pairs)
  return {
    count: own.length,
    valid: values.length,
    mean: mean(values),
    range: values.length ? [Math.min(...values), Math.max(...values)] : undefined,
    wins: own.filter((t) => t.result === 'win').length,
    losses: own.filter((t) => t.result === 'loss').length,
    pairs: pairs.length,
    delta,
    better: pairs.filter((x) => x > 0).length,
    equal: pairs.filter((x) => x === 0).length,
    meets:
      pairs.length !== own.length || delta === undefined ? undefined : delta > 0 && delta >= r.plan.margin,
  }
}
export function conclusion(r: Experiment, against: number) {
  const a = summary(r, 'training', against),
    b = summary(r, 'holdout', against)
  if (a.meets === undefined || b.meets === undefined) return '样本不完整，不下结论'
  if (a.meets && b.meets) return '两组均达到预设优势'
  if (a.meets !== b.meets) return '两组结论不一致'
  return '两组均未达到预设优势'
}
export function numberText(value?: number) {
  if (value === undefined) return '—'
  return Number(value.toPrecision(5)).toString()
}
export function labNote(r: Experiment) {
  return [
    r.plan.question,
    metricTitle(r.plan) +
      ' · A ' +
      (r.plan.direction === 'higher' ? '较高' : '较低') +
      ' 为优，最小差 ' +
      r.plan.margin +
      '。种子组 ' +
      r.plan.series +
      '。',
    ...r.strategies.map((s, i) => letter(i) + ' · ' + s.label),
    ...r.strategies.slice(1).map((_, i) => {
      const describe = (which: Split) => {
        const s = summary(r, which, i + 1)
        return splitLabel[which] + ' ' + s.pairs + '/' + s.count + ' 对，优势 ' + numberText(s.delta)
      }
      return (
        'A 对 ' +
        letter(i + 1) +
        '：' +
        describe('training') +
        '；' +
        describe('holdout') +
        '。' +
        conclusion(r, i + 1)
      )
    }),
    '仅是该版本的脚本比较，不代表真人表现。请另换种子复核，保留原回归。',
  ]
    .join('\n')
    .slice(0, 1000)
}
