import { combinedLimit, steeringLimit } from '../messages.js'
import { z } from 'zod'
import { CriteriaSchema } from '../core/targets.js'
import { boardSchema } from './objectives.js'
import { methodSchema } from './method.js'
import { playUsageSchema } from './play-policy.js'
import { productionSchema } from './production-schema.js'

export const strategySchema = z.enum(['auto', 'direct', 'grill', 'plan'])
export type Strategy = z.infer<typeof strategySchema>
const key = z.string().min(1).max(80)
const text = z.string().trim().min(1)
export const commandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pause') }),
  z.strictObject({ kind: z.literal('resume') }),
  z.strictObject({
    kind: z.literal('answer'),
    id: key,
    text: text.max(2000),
    delegated: z.boolean().optional(),
  }),
  z.strictObject({ kind: z.literal('skip'), id: key }),
])
export type Command = z.infer<typeof commandSchema>
export const topics = ['游戏设计', '美术', '玩法', '技术', '偏好', '经验'] as const
export const factSchema = z.strictObject({
  topic: z.enum(topics),
  title: text.max(80),
  detail: text.max(1000),
})
export type Fact = z.infer<typeof factSchema>
export const questionSchema = z.strictObject({
  id: key,
  prompt: text.max(600),
  reason: z.string().max(600),
  options: z.array(text.max(180)).max(6),
  recommended: z.number().int().min(-1).max(5),
})
export type Question = z.infer<typeof questionSchema>
export const tools = [
  'consult',
  'read',
  'analyze',
  'search',
  'inspect',
  'play',
  'ask',
  'design',
  'concept',
  'experiment',
  'review',
  'finish',
] as const
export const stepSchema = z.strictObject({
  id: key,
  title: text.max(180),
  tool: z.enum(tools),
  optional: z.boolean(),
  status: z.enum(['pending', 'running', 'done', 'skipped', 'failed']),
  result: z.string().max(1600).optional(),
})
export type Step = z.infer<typeof stepSchema>
const attemptSchema = z.strictObject({
  route: text.max(120),
  target: text.max(300).optional(),
  actions: z.array(text.max(120)).max(8),
  outcome: z.enum(['progress', 'lost', 'stalled', 'miss', 'unstable', 'verified', 'blocked', 'checking']),
  detail: text.max(240),
})
export type Attempt = z.infer<typeof attemptSchema>
// Store only fingerprints. A route can only reorder currently permitted moves.
const signature = z.string().regex(/^[a-f0-9]{32}$/)
export const trailSchema = z.strictObject({
  key: signature,
  path: z.array(signature).min(1).max(8),
  label: text.max(120),
})
export type Trail = z.infer<typeof trailSchema>
export const workflowSchema = z.object({
  production: productionSchema.optional(),
  board: boardSchema.optional(),
  guards: CriteriaSchema.optional(),
  unfinished: z.strictObject({ criteria: CriteriaSchema, visualChange: z.boolean() }).optional(),
  method: methodSchema.optional(),
  usage: playUsageSchema.optional(),
  trails: z.array(trailSchema).max(12).optional(),
  playtests: z.array(attemptSchema).max(24).optional(),
  strategy: strategySchema,
  goal: z.string().max(combinedLimit),
  guidance: z.array(text.max(steeringLimit)).max(32).optional(),
  steps: z.array(stepSchema).max(80),
  events: z.array(z.string().max(600)).max(96),
  question: questionSchema.optional(),
  answers: z
    .array(z.object({ question: questionSchema, answer: text.max(2000), delegated: z.boolean().optional() }))
    .max(24),
  knowledge: z.array(factSchema).max(64),
  paused: z.boolean().optional(),
  pauseRequested: z.boolean().optional(),
  readonly: z.boolean().optional(),
  waitingSince: z.number().optional(),
  waited: z.number().optional(),
})
export type Workflow = z.infer<typeof workflowSchema>
