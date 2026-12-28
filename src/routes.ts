import { z } from 'zod'
import { cardAction, entriesThrough, entrySchema, reviseCard } from './studio/journal.js'
import type { Job } from './desktop/shared.js'
import type { Task } from './engine.js'

const key = z.string().uuid()
const label = z.string().trim().max(100)
export const bookSchema = z.object({
  current: key,
  main: key,
  title: label.optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  routes: z
    .array(
      z.object({
        id: key,
        name: label,
        tip: key,
        undo: z.array(key).default([]),
        journal: z.array(entrySchema).max(512).optional(),
      }),
    )
    .min(1),
  marks: z.record(key, label).default({}),
})
export type Book = z.infer<typeof bookSchema>
export type Route = Book['routes'][number]
export const actionSchema = z.discriminatedUnion('kind', [
  cardAction,
  z.strictObject({ kind: z.enum(['switch', 'main', 'fork', 'rewind', 'restore']), id: key }),
  z.strictObject({ kind: z.enum(['title', 'rename', 'mark']), id: key, text: label }),
  z.strictObject({ kind: z.enum(['pin', 'archive']), value: z.boolean() }),
])
export type Action = z.infer<typeof actionSchema>
export function chain(index: Map<string, Job>, tip: string) {
  const turns: Job[] = []
  const seen = new Set<string>()
  let job = index.get(tip)
  const thread = job?.threadId
  while (job && !seen.has(job.id) && (!thread || job.threadId === thread)) {
    seen.add(job.id)
    turns.push(job)
    job = job.parent ? index.get(job.parent) : undefined
  }
  return turns.reverse()
}
export function current(book: Book) {
  return book.routes.find((r) => r.id === book.current)!
}
// Journal entries are immutable. Moving a tip only needs to copy the
// structural fields; do not duplicate months of notes for every turn.
function copyBook(book: Book): Book {
  return { ...book, marks: { ...book.marks }, routes: book.routes.map((r) => ({ ...r, undo: [...r.undo] })) }
}
export function branch(book: Book, tip: string, id = crypto.randomUUID() as string, lineage?: Job[]) {
  // The fork owns a copy of its journal. Entries from after a rewind
  // remain in the parent, and are invisible outside their actual lineage.
  const events = current(book)?.journal
  const journal = lineage ? entriesThrough(events, lineage) : events
  book.routes.push({
    id,
    name: '分支 ' + book.routes.length,
    tip,
    undo: [],
    ...(journal?.length ? { journal: [...journal] } : {}),
  })
  book.current = id
}
export function advance(existing: Book | undefined, job: Job, replace = false, jobs?: Job[]): Book {
  if (!existing)
    return {
      current: job.id,
      main: job.id,
      marks: {},
      routes: [{ id: job.id, name: '主线', tip: job.id, undo: [] }],
    }
  const book = copyBook(existing)
  const route = current(book)
  book.archived = false
  if (replace) {
    route.undo.push(route.tip)
    route.tip = job.id
  } else if (
    job.forkRound ||
    job.revision ||
    job.replacement ||
    job.producer?.run === job.id ||
    (!job.producer && jobs?.find((j) => j.id === route.tip)?.producer?.run === route.id) ||
    route.tip !== job.parent
  ) {
    const lineage =
      jobs && job.parent && route.journal?.length
        ? chain(new Map(jobs.map((j) => [j.id, j])), job.parent)
        : undefined
    branch(book, job.id, job.id, lineage)
    if (job.producer?.run === job.id) {
      const title = Array.from(job.producer.plan.goal.replace(/\s+/g, ' '))
      current(book).name = '制作 · ' + title.slice(0, 26).join('') + (title.length > 26 ? '…' : '')
    }
  } else route.tip = job.id
  return book
}
// Older installations have only parent pointers. Reconstruct every leaf,
// preserving the last visited path rather than merging siblings by timestamp.
export function restoreBooks(jobs: Job[], saved: Record<string, Book> = {}) {
  const books: Record<string, Book> = {}
  const ids = new Map(jobs.map((j) => [j.id, j]))
  for (const job of [...jobs].reverse()) {
    const id = job.threadId ?? job.id
    const book = saved[id]
    if (
      !books[id] &&
      book &&
      current(book) &&
      book.routes.some((r) => r.id === book.main) &&
      book.routes.every((r) => ids.get(r.tip)?.threadId === id)
    ) {
      books[id] = book
    }
    if (books[id] === book && book) continue
    const prior = books[id]
    const parent = prior?.routes.find((r) => r.tip === job.parent)
    if (parent) prior.current = parent.id
    books[id] = advance(prior, job)
  }
  return books
}
export function manage(original: Book, jobs: Job[], input: Action) {
  const op = actionSchema.parse(input)
  const book = copyBook(original)
  const route = current(book)
  const index = new Map(jobs.map((j) => [j.id, j]))
  const get = (id: string) => {
    const r = book.routes.find((r) => r.id === id)
    if (!r) throw Error('分支已不存在。')
    return r
  }
  switch (op.kind) {
    case 'card':
      if (op.route !== route.id) throw Error('当前分支已变化。')
      route.journal = reviseCard(route.journal ?? [], op, chain(index, route.tip))
      break
    case 'switch':
      book.current = get(op.id).id
      break
    case 'main':
      book.main = book.current = get(op.id).id
      break
    case 'title':
      book.title = op.text
      break
    case 'rename':
      if (op.text) get(op.id).name = op.text
      break
    case 'pin':
      book.pinned = op.value
      break
    case 'archive':
      book.archived = op.value
      break
    case 'restore': {
      if (!route.undo.includes(op.id) || !index.has(op.id)) throw Error('没有可恢复的记录。')
      route.undo = route.undo.filter((id) => id !== op.id)
      route.undo.push(route.tip)
      route.tip = op.id
      break
    }
    default: {
      if (!chain(index, route.tip).some((j) => j.id === op.id)) throw Error('请先切换到对应分支。')
      if (op.kind === 'mark') {
        if (op.text) book.marks[op.id] = op.text
        else delete book.marks[op.id]
      }
      if (op.kind === 'fork') branch(book, op.id, undefined, chain(index, op.id))
      if (op.kind === 'rewind' && route.tip !== op.id) {
        route.undo.push(route.tip)
        route.tip = op.id
      }
    }
  }
  return book
}
export function routeName(book: Book, r: Route) {
  return r.id === book.main
    ? r.name === '主线'
      ? '主线'
      : '主线 · ' + r.name
    : r.name === '主线'
      ? '原主线'
      : r.name
}
export function playable(job: Job) {
  if (job.task.chat || job.task.mode === 'init' || job.workflow?.readonly || job.task.strategy === 'plan')
    return false
  if (job.status === 'stopping') return false
  if (job.status === 'running') return !!(job.checkpoint && (job.workflow?.paused || job.workflow?.question))
  return job.checkpoint ?? (job.status === 'passed' || job.status === 'partial')
}

export function creating(job: Job) {
  if (job.revision?.recheck.length && job.checkpoint) return true
  const p = job.workflow?.production
  return (
    !!job.task.create &&
    !job.forkRound &&
    (!p || p.proofs.length < p.design.stages.length || job.status !== 'passed')
  )
}

// Renderer configuration, manual follow-ups, queue hand-offs and interruption
// recovery must all select the same version. A plan is not a playable build.
export function snapshotOf(
  job: Job,
): Pick<Task, 'site' | 'config' | 'entry' | 'width' | 'height' | 'state' | 'edit' | 'access'> {
  const { task: t, output, frozen } = job
  const sep = output.includes('\\') ? '\\' : '/'
  const site = frozen?.site ? output + sep + 'input' : t.site
  const access = t.access === 'auto' && !t.edit ? { access: t.access } : {}
  const project = 'project.json'
  if (creating(job) && job.workflow?.production && !playable(job) && site)
    return { ...access, site, config: output + sep + project }
  if (playable(job) || (t.mode === 'init' && job.status === 'passed'))
    return {
      ...access,
      site: t.mode === 'init' ? site : output + sep + 'play',
      config: output + sep + project,
    }
  if (t.config)
    return { ...access, site, config: frozen?.config ? output + sep + 'seed' + sep + project : t.config }
  return { ...access, site, entry: t.entry, width: t.width, height: t.height, state: t.state, edit: t.edit }
}
export function promptText(job: Job) {
  if (job.forkRound) return '从第 ' + job.forkRound + ' 轮候选开分支'
  return [job.task.goal, job.task.feedback].filter(Boolean).join('\n')
}
