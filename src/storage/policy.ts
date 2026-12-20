import { z } from 'zod'

export const policies = z.object({
  writeMode: z.enum(['isolate', 'review', 'direct']).default('isolate'),
  maxCalls: z.int().min(1).max(500).default(80),
  reserveGB: z.int().min(1).max(500).default(5),
  reserveMB: z.int().min(256).max(32768).default(1024),
  cacheSlots: z.int().min(0).max(12).default(2),
  evidenceDays: z.int().min(0).max(365).default(30),
})
export type Policy = z.infer<typeof policies>
