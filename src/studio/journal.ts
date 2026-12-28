import { z } from 'zod'

const uuid = z.string().uuid()
export const cardSchema = z.strictObject({
  origin: z.string().trim().min(1).max(160).optional(),
  title: z.string().trim().min(1).max(100),
  detail: z.string().trim().max(1000),
  kind: z.enum(['task', 'issue', 'decision']),
  priority: z.enum(['high', 'normal', 'low']),
  state: z.enum(['open', 'making', 'verified', 'intentional', 'parked']),
})
export type Card = z.infer<typeof cardSchema>
export const entrySchema = z.strictObject({
  card: cardSchema,
  id: uuid,
  at: uuid,
  proof: uuid.optional(),
  reason: z.string().max(500),
  time: z.int().positive(),
})
export type Entry = z.infer<typeof entrySchema>
export const cardAction = z.strictObject({
  kind: z.literal('card'),
  route: uuid,
  tip: uuid,
  revision: z.int().nonnegative(),
  item: uuid.optional(),
  card: cardSchema,
  proof: uuid.optional(),
  reason: z.string().trim().max(500),
})
export type CardAction = z.infer<typeof cardAction>
export const stateLabels = {
  open: '待办',
  making: '进行中',
  verified: '已核实',
  intentional: '有意保留',
  parked: '暂缓',
}
export const kindLabels = { task: '任务', issue: '问题', decision: '决定' }
export const priorityLabels = { high: '优先', normal: '普通', low: '稍后' }
export function entriesThrough(log: Entry[] | undefined, path: readonly { id: string }[]) {
  const ids = new Set(path.map((j) => j.id))
  return (log ?? []).filter((e) => ids.has(e.at) && (!e.proof || ids.has(e.proof)))
}
export function latestCards(log: Entry[]) {
  const items = new Map<string, Entry>()
  for (const e of log) items.set(e.id, e)
  return [...items.values()].sort((a, b) => {
    const priority = { high: 0, normal: 1, low: 2 }
    return priority[a.card.priority] - priority[b.card.priority] || b.time - a.time
  })
}
export function reviseCard(
  log: Entry[],
  action: CardAction,
  path: readonly { id: string; checkpoint?: boolean; status: string }[],
): Entry[] {
  const visible = entriesThrough(log, path)
  const old = visible.findLast((e) => e.id === action.item)
  if (log.length !== action.revision || path.at(-1)?.id !== action.tip || (action.item && !old))
    throw Error('分支内容已改变，请重新打开工作台。')
  if (log.length >= 512) throw Error('这条分支的任务记录已满。')
  const { card, proof, reason } = action
  if (old && old.card.origin !== card.origin) throw Error('不能更改记录来源。')
  if (!old && card.origin && visible.some((e) => e.card.origin === card.origin))
    throw Error('已有同源记录，请在任务与问题中处理。')
  if (card.state === 'verified' && !proof) throw Error('请关联一个复测通过的保存点。')
  if (proof && !path.some((v) => v.id === proof && v.status === 'passed' && v.checkpoint))
    throw Error('请选择本分支通过复测的版本。')
  if (['intentional', 'verified', 'parked'].includes(card.state) && !reason)
    throw Error('请填写处理依据，说明你核实了什么。')
  if (old && old.card.kind !== card.kind) throw Error('不能更改记录类别。')
  return [
    ...log,
    {
      id: old?.id ?? crypto.randomUUID(),
      at: action.tip,
      time: Date.now(),
      card,
      ...(proof ? { proof } : {}),
      reason,
    },
  ]
}
export function cardPrompt(card: Card) {
  return [
    kindLabels[card.kind] + '：' + card.title,
    card.detail,
    '请复现并给出可检查的结果，保留其他验收条件。',
  ]
    .filter(Boolean)
    .join('\n')
}
