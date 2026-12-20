import { z } from 'zod'

const name = z.string().trim().min(1).max(120)
const target = z
  .strictObject({
    scenario: name,
    step: name,
    metric: z.enum([
      'state',
      'text',
      'p95',
      'response_ms',
      'font',
      'width',
      'height',
      'ready',
      'scene',
      'component',
    ]),
    key: name,
    op: z.enum(['eq', 'gte', 'lte', 'between']),
    value: z.union([z.number(), z.boolean(), z.string().max(1000)]),
    upper: z.number().optional(),
    prefer: z.enum(['min', 'max']).optional(),
  })
  .superRefine(({ metric, key, step, op, value, upper, prefer }, ctx) => {
    const invalid = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (prefer && (typeof value !== 'number' || op === 'eq')) invalid('候选偏好仅适用于数值区间或不等式')
    if (metric === 'p95' && step !== '*') invalid('帧间隔按场景采样，step 填 *')
    if ((metric === 'ready' || metric === 'p95' || metric === 'scene') !== (key === '*'))
      invalid('可操作控件数、场景和帧间隔的 key 填 *，其他指标必须指明键')
    if (
      metric === 'scene' &&
      (op !== 'eq' || typeof value !== 'string' || !value.trim() || value.length > 120)
    )
      invalid('场景须使用明确名称和 eq')
    // A bounded sample can prove presence, not absence or the global total.
    if (
      metric === 'component' &&
      (op !== 'gte' || typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 24)
    )
      invalid('只能验证组件至少出现多少次（1–24）')
    if (metric === 'state' && op !== 'eq' && op !== 'between') invalid('状态改变必须给出精确目标或闭区间')
    if (metric === 'text' && (op !== 'eq' || typeof value !== 'string'))
      invalid('文案须给出实际显示的完整字符串')
    if (
      (op !== 'eq' || (metric !== 'state' && metric !== 'text' && metric !== 'scene')) &&
      typeof value !== 'number'
    )
      invalid('此指标需要数值')
    if (op === 'between') {
      if (typeof value !== 'number' || upper === undefined || upper < value) invalid('需要有效的上下界')
    } else if (upper !== undefined) invalid('仅闭区间填写 upper')
  })

/** A per-experiment contract, never a permission inherited by the next message. */
export const CriteriaSchema = z.strictObject({
  visual: z.boolean(),
  targets: z.array(target).max(32),
})
export type Criteria = z.infer<typeof CriteriaSchema>
