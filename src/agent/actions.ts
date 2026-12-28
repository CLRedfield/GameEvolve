import { z } from 'zod'
import type { Allowance } from './play-policy.js'
import { availableTools, type Limits } from './capabilities.js'
import { agendaSchema, diagnosisSchema } from './objectives.js'
import { designSchema, coverageSchema } from './production-schema.js'
import { methodSchema } from './method.js'
import { motion } from '../browser/contracts.js'
import { CriteriaSchema } from '../core/criteria.js'
import { factSchema, questionSchema } from './contracts.js'

// Explicit collaboration choices constrain tools; they never select a domain
// or prescribe a sequence. Only the new user message can set a shortcut.
export function strategyFor(selection: import('./contracts.js').Strategy | undefined, request: string) {
  if (selection === 'plan') return selection
  if (
    /只(?:要|做|需|给|出)?(?:先)?(?:规划|计划|方案|讨论|分析|调查)|(?:先|暂时)?(?:不要|别|不许|不用|禁止)(?:动手|实施|实装|执行|写代码|修改(?:文件|代码|项目)|改代码)|(?:先别改|暂时不改|先不改|先(?:讲解|解释|分析|讨论)(?:一下)?)(?:吧|下)?[，,。；;！!\s]*$|先(?:给我|出|看|做)?(?:一份|个)?(?:计划|方案)[，,。；;\s]*$|\bplan only\b/i.test(
      request,
    )
  )
    return 'plan'
  if (selection && selection !== 'auto') return selection
  if (/(?:不要|不用|别)(?:再)?(?:问我|追问|提问|grill)|直接执行|无需确认|你自己决定/i.test(request))
    return 'direct'
  if (/\bgrill\b|grill我|深度(?:访谈|提问|追问)|先问清楚/i.test(request)) return 'grill'
  return 'auto'
}

const name = z.string().trim().min(1).max(120)
const probe = z.strictObject({ name, selector: name, optional: z.boolean() })
const input = z.strictObject({
  id: name,
  ...motion,
  wait_for: name.optional(),
  click: name.optional(),
  key: name.optional(),
  point: z.tuple([z.int().nonnegative(), z.int().nonnegative()]).optional(),
  delay: z.int().min(0).max(3000).optional(),
  probes: z.array(probe).max(16).optional(),
})
// Never accept an arbitrary URL or a page script. All scenes start from a
// configured entry. Only the game-provided read hook may expose state.
export const sceneSchema = z.strictObject({
  id: name,
  base: name.optional(),
  path: name.optional(),
  seed: name.optional(),
  state: name.optional(),
  width: z.int().min(240).max(4096).optional(),
  height: z.int().min(200).max(4096).optional(),
  steps: z
    .array(
      input.extend({
        samples: z
          .array(z.strictObject({ id: name, delay: z.int().min(0).max(3000) }))
          .min(1)
          .max(8)
          .optional(),
      }),
    )
    .min(1)
    .max(16),
})
export type Scene = z.infer<typeof sceneSchema>
// A challenge is observational. Its target never grants the editor permission
// to change a state field; only the separate experiment contract can do that.
export const challengeSchema = z
  .strictObject({
    metric: z.enum(['state', 'scene', 'component', 'ready', 'text']),
    key: name,
    op: z.enum(['eq', 'gte', 'lte']),
    value: z.union([z.number(), z.boolean(), z.string().min(1).max(120)]),
    moves: z.array(input).min(1).max(4),
    depth: z.int().min(1).max(8).default(4),
    history: z.enum(['prefer', 'ignore', 'avoid']).optional(),
    pattern: z.enum(['variety', 'repeat']).optional(),
    approach: z.enum(['goal', 'explore', 'novice']).optional(),
  })
  .superRefine((g, ctx) => {
    const reject = (message: string) => ctx.addIssue({ code: 'custom', message })
    if ((g.metric === 'scene' || g.metric === 'ready') !== (g.key === '*'))
      reject('场景与可操作数用 *，其他目标须指定字段')
    if ((g.metric === 'scene' || g.metric === 'text') && (g.op !== 'eq' || typeof g.value !== 'string'))
      reject('场景或文案需要准确名称')
    if (
      g.metric === 'component' &&
      (g.op !== 'gte' ||
        typeof g.value !== 'number' ||
        !Number.isInteger(g.value) ||
        g.value < 1 ||
        g.value > 24)
    )
      reject('组件只能验证至少出现 1–24 次')
    if ((g.op !== 'eq' || g.metric === 'ready') && typeof g.value !== 'number') reject('此目标需要数值')
    if (g.moves.some((m) => [m.click, m.point, m.key].filter(Boolean).length !== 1))
      reject('每个候选动作必须有且仅有一种输入')
  })
export type Challenge = z.infer<typeof challengeSchema>
const common = { title: name, optional: z.boolean().default(false) }
const inspect = z.strictObject({ ...common, tool: z.literal('inspect'), explore: z.boolean() })
const play = z.strictObject({
  ...common,
  tool: z.literal('play'),
  scene: sceneSchema,
  challenge: challengeSchema.optional(),
  repeat: z.int().min(1).max(3).optional(),
})
const review = z.strictObject({ ...common, tool: z.literal('review'), scene: name.optional() })
const basic = [
  z.strictObject({
    ...common,
    tool: z.literal('consult'),
    section: z.enum([
      'design',
      'decisions',
      'items',
      'modules',
      'studies',
      'standards',
      'evidence',
      'failures',
      'routes',
      'kit',
    ]),
    query: name.optional(),
    offset: z.int().nonnegative().optional(),
  }),
  z.strictObject({
    ...common,
    tool: z.literal('analyze'),
    paths: z.array(z.string().min(1).max(4096)).min(1).max(8),
  }),
  z.strictObject({
    ...common,
    tool: z.literal('read'),
    path: z.string().max(4096),
    offset: z.int().nonnegative().optional(),
  }),
  z.strictObject({
    ...common,
    tool: z.literal('search'),
    query: name,
    offset: z.int().nonnegative().optional(),
  }),
  z.strictObject({
    title: name,
    optional: z.literal(false).default(false),
    tool: z.literal('ask'),
    ...questionSchema.omit({ id: true }).shape,
  }),
] as const
const insights = [...basic, inspect, play, review] as const
const delivery = z.strictObject({
  title: name,
  tool: z.literal('finish'),
  reply: z.string().trim().min(1).max(10000),
  complete: z.boolean(),
})
const experiment = z.strictObject({
  title: name,
  tool: z.literal('experiment'),
  coverage: coverageSchema.optional(),
  criteria: CriteriaSchema.extend({ targets: CriteriaSchema.shape.targets.max(32) }),
  files: z.array(z.string().max(4096)).max(64).optional(),
  scenes: z.array(sceneSchema).max(8),
  reuse: z.array(name).max(8),
  brief: z.string().trim().min(1).max(1600),
  // Choose by names already present in the validated replay, never by a filesystem path.
  designFrame: z.strictObject({ scenario: name, step: name }).optional(),
  // A narrow user instruction takes precedence over the default art direction.
  limitQuote: z.string().trim().min(2).max(240).optional(),
  goalId: z.string().min(1).max(48).optional(),
  method: methodSchema.optional(),
})
const preparation = [
  z.strictObject({ ...common, tool: z.literal('design') }),
  z.strictObject({ ...common, tool: z.literal('concept'), illustration: z.boolean().optional() }),
] as const
const planning = [...preparation, experiment, delivery] as const
const action = z.discriminatedUnion('tool', [...insights, ...planning])
export type Action = z.infer<typeof action>
const header = {
  reason: z.string().max(500),
  knowledge: z.array(factSchema).max(5).default([]),
  diagnosis: diagnosisSchema.optional(),
  agenda: agendaSchema.optional(),
}
export const planSchema = z.strictObject({
  ...header,
  production: designSchema.optional(),
  actions: z.array(action).min(1).max(10),
})
export type Plan = z.infer<typeof planSchema>
const edits = z
  .array(
    z.strictObject({
      path: z.string().max(4096),
      before: z.string(),
      through: z.string().min(1).optional(),
      after: z.string(),
    }),
  )
  .max(32)
const draftName = z.string().trim().min(1).max(48)
const draft = z.strictObject({
  tool: z.literal('draft'),
  title: name,
  name: draftName,
  from: draftName.optional(),
  edits,
  preview: z.boolean().optional(),
  scene: name.optional(),
})
const patch = z.strictObject({
  tool: z.literal('trial'),
  title: name,
  hypothesis: z.string().trim().min(1).max(900),
  refinement: z.string().max(600),
  prototype: z.boolean().default(false),
  from: draftName.optional(),
  edits,
  candidates: z.array(draftName).min(1).max(4).optional(),
})
const replan = z.strictObject({
  tool: z.literal('replan'),
  title: name,
  gap: z.string().trim().min(1).max(400),
})
const editing = [draft, patch, replan] as const
export const trialSchema = z.strictObject({
  ...header,
  action: z.discriminatedUnion('tool', [...insights, ...editing]),
})
export type Trial = z.infer<typeof trialSchema>

// Publish exactly the same capabilities in the descriptions and in submit_result.
// Runtime checks still apply: earlier calls in a batch may have consumed a budget.
export function toolsFor(budget: Allowance, constraints: Partial<Omit<Limits, 'play'>> = {}) {
  const limits: Limits = {
    canAsk: true,
    canDesign: true,
    canGenerate: true,
    planningOnly: false,
    ...constraints,
    play: budget,
  }
  const playable = budget.searches
    ? budget.probes
      ? play
      : play.extend({ challenge: challengeSchema })
    : play.omit({ challenge: true }).extend({
        scene: sceneSchema.extend({ steps: sceneSchema.shape.steps.max(budget.probeSteps) }),
      })
  const actions = [
    ...basic,
    budget.explore ? inspect : inspect.extend({ explore: z.literal(false) }),
    playable,
    review,
    ...preparation,
    limits.create
      ? experiment.required({ coverage: true, goalId: true }).extend({
          scenes: z.array(sceneSchema.extend({ steps: sceneSchema.shape.steps.max(64) })).max(8),
        })
      : experiment.omit({ coverage: true }),
    delivery,
    budget.probes ? draft : draft.extend({ preview: z.literal(false).optional() }),
    patch,
    replan,
  ]
  const schema = (trial: boolean) => {
    const enabled = new Set(availableTools(limits, trial).map((t) => t.tool))
    const [first, ...rest] = actions.filter((a) => enabled.has(a.shape.tool.value))
    return z.discriminatedUnion('tool', [first, ...rest])
  }
  return {
    capabilities: (trial: boolean) => availableTools(limits, trial),
    plan: (limits.create
      ? planSchema.omit({ agenda: true, diagnosis: true })
      : planSchema.omit({ production: true })
    ).extend({ actions: z.array(schema(false)).min(1).max(10) }) as z.ZodType<Plan>,
    trial: (limits.create ? trialSchema.omit({ agenda: true, diagnosis: true }) : trialSchema).extend({
      action: schema(true),
    }) as z.ZodType<Trial>,
  }
}
