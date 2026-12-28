import { z } from 'zod'
import { ScenarioSchema, type Scenario } from '../browser/contracts.js'

// Manual demonstrations are data, not arbitrary Playwright selectors or
// scripts. The normal runner still checks every target in the live page.
const id = z.string().regex(/^#[a-zA-Z_][\w-]{0,94}$/, '请选择具有简单 id 的控件，如 #start')
const point = z.tuple([z.int().min(0).max(4095), z.int().min(0).max(4095)])
const key = z.string().regex(/^(?:Arrow(?:Left|Right|Up|Down)|Space|[a-zA-Z0-9])$/)
const hold = z.int().min(16).max(2000)
export const gestureSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('click'), click: id }),
  z.strictObject({
    kind: z.literal('key'),
    key,
    hold_ms: hold.optional(),
    with_keys: z.array(key).max(2).optional(),
  }),
  z.strictObject({ kind: z.literal('point'), point }),
  z.strictObject({ kind: z.literal('drag'), point, drag_to: point, hold_ms: hold }),
  z.strictObject({ kind: z.literal('wait') }),
])
export const fieldName = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .refine(
    (s) =>
      !/^(?:constructor|prototype|__proto__)$|token|password|secret|cookie|api[_-]?key|credential|session[_-]?id|密码|密钥/i.test(
        s,
      ),
    '该字段不能用作公开的游戏状态',
  )
const check = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('state'),
    field: fieldName,
    value: z.union([z.string().max(320), z.number(), z.boolean(), z.null()]),
  }),
  z.strictObject({ kind: z.literal('text'), selector: id, includes: z.string().trim().min(1).max(160) }),
])
export const actionSchema = z.strictObject({
  gesture: gestureSchema,
  delay: z.int().min(0).max(10000),
  note: z.string().max(320).optional(),
  check: check.optional(),
})
export const tourSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(48),
    view: z.string().min(1).max(120),
    actions: z.array(actionSchema).max(48),
  })
  .refine(
    (t) =>
      t.actions.reduce((n, a) => n + a.delay + ('hold_ms' in a.gesture ? (a.gesture.hold_ms ?? 0) : 0), 0) <=
      90000,
    '一条路线的等待和按住时间不能超过 90 秒',
  )
export type Gesture = z.infer<typeof gestureSchema>
export type Action = z.infer<typeof actionSchema>
export type Tour = z.infer<typeof tourSchema>
export const savedTourSchema = z.strictObject({
  id: z.string().uuid(),
  tour: tourSchema,
  updated: z.int().positive(),
  result: z.enum(['passed', 'failed', 'observed', 'drift']).optional(),
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
})
export type SavedTour = z.infer<typeof savedTourSchema>
export type TourResult = {
  status: NonNullable<SavedTour['result']>
  errors: string[]
  frames: {
    step: string
    values: Record<string, string | number | boolean | null>
    text?: string
    drift: boolean
  }[]
}
export type TourView = Pick<Scenario, 'id' | 'width' | 'height' | 'state' | 'seed'>
export type TourData = { views: TourView[]; tours: SavedTour[] }
export type Recording = { active: boolean; actions: Action[]; warnings: string[] }

export function label(g: Gesture) {
  switch (g.kind) {
    case 'click':
      return '点击 ' + g.click
    case 'key':
      return (
        '按键 ' + [g.key, ...(g.with_keys ?? [])].join(' + ') + (g.hold_ms ? ' · ' + g.hold_ms + ' ms' : '')
      )
    case 'point':
      return '点按 ' + g.point.join(', ')
    case 'drag':
      return '拖动 ' + g.point.join(', ') + ' → ' + g.drag_to.join(', ')
    case 'wait':
      return '观察'
  }
}

export function scenarioFor(input: Tour, views: Scenario[]): Scenario {
  const tour = tourSchema.parse(input)
  const source = views.find((v) => v.id === tour.view)
  if (!source) throw Error('录制时的场景已不存在。')
  if (!tour.actions.some((a) => a.gesture.kind !== 'wait')) throw Error('请先演示一次操作。')
  return ScenarioSchema.parse({
    ...source,
    id: '演示 · ' + tour.title,
    steps: tour.actions.map(({ gesture, check, delay }, i) => {
      const { kind, ...move } = gesture
      if (check?.kind === 'state' && !source.state)
        throw Error('当前场景未配置游戏状态，请改用可见文字检查。')
      const alias = '目标' + (i + 1)
      return {
        ...move,
        id: '步骤 ' + (i + 1),
        guarded: true,
        delay_ms: delay,
        ...(check?.kind === 'state' && { expect: { [check.field]: check.value } }),
        ...(check?.kind === 'text' && {
          probes: { [alias]: check.selector },
          text: { [alias]: check.includes },
        }),
      }
    }),
  })
}
export function tourFeedback(tour: Tour) {
  return [
    '请按「' + tour.title + '」复现并修复，保留已有检查。场景：' + tour.view,
    ...tour.actions.map(
      (a, i) =>
        i +
        1 +
        '. ' +
        label(a.gesture) +
        '，等待 ' +
        a.delay +
        ' ms' +
        (a.note ? '；问题：' + a.note : '') +
        (a.check
          ? '；期望：' +
            (a.check.kind === 'state'
              ? a.check.field + ' = ' + JSON.stringify(a.check.value)
              : a.check.selector + ' 包含 ' + a.check.includes)
          : ''),
    ),
  ].join('\n')
}
