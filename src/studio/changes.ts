import { z } from 'zod'
import type { Production } from '../agent/production-schema.js'
export type Brief = {
  name: string
  goal: string
  style: string
  routes: { name: string; steps: number; checks: number; frames: string[]; hasState: boolean }[]
  production?: Production
}

export const revisionSchema = z.strictObject({
  kind: z.enum(['goal', 'acceptance']),
  item: z.string().trim().min(1).max(48).optional(),
  after: z.string().trim().min(1).max(700),
  reason: z.string().trim().min(1).max(480),
})
export type Revision = z.infer<typeof revisionSchema>
export const revisionRecord = z.strictObject({
  input: revisionSchema,
  label: z.string().max(120),
  before: z.string().max(8000),
  recheck: z.array(z.string().max(120)).max(24),
  source: z.string().uuid(),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
})
export type RevisionRecord = z.infer<typeof revisionRecord>
export function revisionLabel(change: RevisionRecord) {
  return (
    '变更「' +
    change.label +
    '」：' +
    change.input.after +
    '。依据：' +
    change.input.reason +
    (change.recheck.length ? '。需要重新验收：' + change.recheck.join('、') : '')
  )
}
