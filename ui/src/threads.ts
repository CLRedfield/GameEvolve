import { requestLimit } from '../../src/messages.js'
import { z } from 'zod'
import { strategySchema } from '../../src/agent/contracts.js'
import type { Job } from './common.js'
import { skillOptionsSchema } from '../../src/skill-options.js'
import { modelControlsSchema } from '../../src/model-controls.js'
import { chain, current, restoreBooks, type Book, type Route, type Action } from '../../src/routes.js'

export type Thread = {
  id: string
  latest: Job
  turns: Job[]
  book: Book
  route: Route
  paths: Map<string, Job[]>
  index: Map<string, Job>
  title: string
}
const draft = z.object({
  create: z.boolean().optional(),
  text: z.string().max(requestLimit),
  strategy: strategySchema.optional(),
  reply: z
    .object({ job: z.string(), question: z.string(), choice: z.int().optional(), text: z.string().max(2000) })
    .optional(),
  mode: z.enum(['pi', 'local', 'chat']).optional(),
  rounds: z.number().int().min(0).max(20).optional(),
  skillOptions: skillOptionsSchema.optional(),
  controls: modelControlsSchema.optional(),
  fixed: z.boolean().optional(),
  design: z.enum(['keep', 'reset', 'auto']).optional(),
  preferences: z.string().max(2000).optional(),
})
export type Draft = z.infer<typeof draft>
export type WriteDraft = (patch: Partial<Draft>, sent?: string) => void
export type Manage = (action: Action) => Promise<void>
export const draftKey = 'gameevolve.drafts.v1'
export function readDrafts() {
  try {
    // A corrupt entry should not clear other branches' unsent work.
    const entries = z.array(z.unknown()).parse(JSON.parse(localStorage.getItem(draftKey) ?? '[]'))
    const item = z.tuple([z.string(), draft])
    const drafts = new Map<string, Draft>()
    for (const entry of entries) {
      const result = item.safeParse(entry)
      if (result.success) drafts.set(...result.data)
    }
    return drafts
  } catch {
    return new Map<string, Draft>()
  }
}

export function threadsOf(jobs: Job[], books = restoreBooks(jobs)) {
  const threads = new Map<string, Thread>()
  const index = new Map(jobs.map((j) => [j.id, j]))
  for (const job of jobs) {
    const id = job.threadId ?? job.id
    if (threads.has(id)) continue
    const book = books[id]
    if (!book) continue
    const route = current(book)
    const paths = new Map(book.routes.map((r) => [r.id, chain(index, r.tip)]))
    const turns = paths.get(route.id)!
    if (!turns.length) continue
    const first = turns[0]
    const title =
      book.title ||
      (
        first.task.goal ||
        first.task.feedback ||
        { local: '本地检查', init: '生成配置', pi: '按配置迭代' }[first.task.mode]
      )
        .replace(/\s+/g, ' ')
        .slice(0, 42)
    threads.set(id, { id, latest: turns.at(-1)!, turns, book, route, paths, index, title })
  }
  return threads
}
