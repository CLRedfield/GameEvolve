import { z } from 'zod'
import { skillIdSchema } from '../skill-options.js'

export const noteSchema = z.strictObject({
  title: z.string().trim().min(1).max(80),
  detail: z.string().trim().min(1).max(1200),
})
export const lessonSchema = noteSchema.extend({
  id: z.string().uuid(),
  scope: z.enum(['personal', 'project', 'skill']),
  skill: skillIdSchema.optional(),
  project: z.string().optional(),
})
export type Lesson = z.infer<typeof lessonSchema>
export type LessonInput = Omit<Lesson, 'id' | 'project'>
export const draftSchema = z.strictObject({
  name: skillIdSchema,
  description: z.string().trim().min(1).max(300),
  triggers: z.array(z.string().trim().min(2).max(60)).max(12),
  instructions: z.string().trim().min(1).max(8000),
})
export type SkillDraft = z.infer<typeof draftSchema>

// Only confirmed rules are global. An experiment's own notes never enter this store automatically.
export function lessonsFor(entries: Lesson[], project: string) {
  return entries
    .filter((e) => e.scope !== 'project' || e.project === project)
    .map(({ scope, title, detail, skill }) => ({ scope, title, detail, skill }))
}
type Note = z.infer<typeof noteSchema>
export function rankNotes<T extends Note>(
  items: T[],
  query: string,
  bonus: (item: T) => number,
  budget: number,
  count: number,
  minimum = count,
) {
  const words = new Set(query.toLowerCase().match(/[a-z0-9_]{2,}/g))
  for (const m of query.matchAll(/(?=([\p{Script=Han}]{2}))/gu)) words.add(m[1])
  const terms = [...words].slice(-512)
  const ordered = items
    .toReversed()
    .map((item) => {
      const text = (item.title + ' ' + item.detail).toLowerCase()
      let score = bonus(item)
      for (const term of terms) if (text.includes(term)) score++
      return { item, score }
    })
    .sort((a, b) => b.score - a.score)
  const selected: T[] = []
  for (const { item, score } of ordered) {
    if (selected.length >= count || (!score && selected.length >= minimum)) break
    const size = item.title.length + item.detail.length
    if (size > budget) continue
    budget -= size
    selected.push(item)
  }
  return selected
}

export function selectLessons(entries: LessonInput[], query: string, skill?: string) {
  const allowed = entries.filter((e) =>
    skill ? e.scope === 'skill' && e.skill === skill : e.scope !== 'skill',
  )
  return rankNotes(allowed, query, (e) => (e.scope === 'project' ? 5 : 0), 4000, 10).map(
    (e) => e.title + '：' + e.detail,
  )
}
