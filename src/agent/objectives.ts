import { z } from 'zod'
import type { Criteria } from '../core/criteria.js'

const line = z.string().trim().min(1).max(300)
const list = z.array(line).max(8)
const key = z.string().trim().min(1).max(48)
export const diagnosisSchema = z.strictObject({
  goal: line,
  protect: list,
  success: list,
  unknown: list,
  hypotheses: z
    .array(
      z
        .strictObject({
          cause: line,
          check: line,
          status: z.enum(['open', 'supported', 'refuted']),
          evidence: line.optional(),
        })
        .refine((h) => h.status === 'open' || !!h.evidence, '判断假设必须给出依据'),
    )
    .max(6),
})

const objective = z.strictObject({
  id: key,
  title: line,
  after: z.array(key).max(24).default([]),
  optional: z.boolean().default(false),
})
export const agendaSchema = z.array(objective).max(24)
export const boardSchema = z.strictObject({
  diagnosis: diagnosisSchema.optional(),
  nodes: agendaSchema,
  done: z.array(key).max(24),
  active: key.optional(),
  revision: z.int().nonnegative(),
  reason: z.string().max(500),
})
export type Board = z.infer<typeof boardSchema>
type Revision = { reason: string; diagnosis?: Board['diagnosis']; agenda?: Board['nodes'] }

export function emptyBoard(): Board {
  return { nodes: [], done: [], revision: 0, reason: '' }
}

export function openNodes(board: Board) {
  return board.nodes.filter((n) => !board.done.includes(n.id) && n.id !== board.active)
}

// Optional work never withholds an otherwise verified delivery.
export function pendingTitles(board: Board) {
  return openNodes(board)
    .filter((node) => !node.optional)
    .map((node) => node.title)
}

export function readyNodes(board: Board) {
  return openNodes(board).filter((n) => n.after.every((id) => board.done.includes(id)))
}

// The author can replace the outstanding work, not the completion ledger.
// Dependencies are facts about prerequisites, not an instruction to run a fixed sequence.
export function revise(board: Board, change: Revision): Board {
  if (!change.agenda && !change.diagnosis) return board
  const next = { ...board, revision: board.revision + 1, reason: change.reason }
  if (change.diagnosis) next.diagnosis = change.diagnosis
  if (!change.agenda) return boardSchema.parse(next)
  if (!change.reason.trim()) throw Error('调整计划时请说明改变的依据。')
  const fixed = board.nodes.filter((n) => board.done.includes(n.id) || n.id === board.active)
  next.nodes = [...fixed, ...change.agenda]
  const byId = new Map(next.nodes.map((n) => [n.id, n]))
  if (byId.size !== next.nodes.length) throw Error('目标 ID 重复；计划只列未执行的节点。')
  for (const node of openNodes(board)) {
    const replacement = byId.get(node.id)
    if (!node.optional && (!replacement || replacement.optional || replacement.title !== node.title))
      throw Error('未验收的必要目标不能删除、改名或降级：' + node.id)
  }
  const visited = new Set<string>()
  const visiting = new Set<string>()
  function visit(id: string) {
    if (visited.has(id)) return
    const node = byId.get(id)
    if (!node) throw Error('计划依赖不存在：' + id)
    if (visiting.has(id)) throw Error('计划存在循环依赖：' + id)
    visiting.add(id)
    node.after.forEach(visit)
    visiting.delete(id)
    visited.add(id)
  }
  next.nodes.forEach((n) => visit(n.id))
  return boardSchema.parse(next)
}

export function activate(board: Board, title: string, id?: string): Board {
  const ready = readyNodes(board)
  if (!board.nodes.length && !id) return board
  const selected = id ? ready.find((n) => n.id === id) : ready.length === 1 ? ready[0] : undefined
  if (!selected) throw Error('请为「' + title + '」选择已就绪的 goalId：' + ready.map((n) => n.id).join('、'))
  return { ...board, active: selected.id }
}

export function settle(board: Board, passed: boolean): Board {
  if (!board.active) return board
  return { ...board, active: undefined, done: passed ? [...board.done, board.active] : board.done }
}

// Wildcard targets were defined against the then-current scene set. Adding a scene
// must not broaden or erase them, even when a failed experiment returns to planning.
export function combineCriteria(
  previous: Criteria | undefined,
  current: Criteria,
  scenes: string[],
  adding: boolean,
): Criteria {
  if (!previous) return current
  const old = previous.targets.flatMap((t) =>
    adding && t.scenario === '*' ? scenes.map((scenario) => ({ ...t, scenario })) : [t],
  )
  const targets = new Map([...old, ...current.targets].map((t) => [JSON.stringify(t), t]))
  return { visual: previous.visual || current.visual, targets: [...targets.values()] }
}
