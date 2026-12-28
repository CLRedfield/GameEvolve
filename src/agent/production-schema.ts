import { z } from 'zod'
import { combinedLimit } from '../messages.js'
import { CriteriaSchema } from '../core/targets.js'

const id = z.string().trim().min(1).max(48)
const title = z.string().trim().min(1).max(120)
const detail = z.string().trim().min(1).max(700)
const scalar = z.union([z.string().max(1000), z.boolean(), z.number()])
const entry = z.strictObject({
  id,
  role: detail,
  needs: z.array(id).max(32).optional(),
  // Causal observation: an authored entry, not a label in a manifest.
  signal: title.optional(),
  value: scalar.optional(),
})
const study = z.strictObject({
  id,
  item: id,
  question: detail,
  key: title,
  measure: z.enum(['distinct', 'changes', 'min', 'max', 'spread', 'endings']),
  min: z.number().optional(),
  max: z.number().optional(),
})
const kit = z.enum(['scenes', 'input', 'save', 'clock', 'assets', 'random'])
const architecture = z.strictObject({
  choice: detail,
  modules: z
    .array(
      z.strictObject({
        path: title,
        role: detail,
        needs: z.array(title).max(16).optional(),
        kit: kit.optional(),
      }),
    )
    .max(64),
})
export type Kit = z.infer<typeof kit>
const item = z.strictObject({
  id,
  title,
  design: detail,
  quantity: z.int().min(1).max(100000),
  unit: title,
  variety: detail,
  acceptance: detail,
  catalog: z.array(entry).min(1).max(256).optional(),
  generator: detail.optional(),
  modules: z.array(title).max(32).optional(),
})
const milestone = z.strictObject({
  id,
  title,
  after: z.array(id).max(24),
  approach: detail,
  items: z.array(id).min(1).max(16),
})

// These describe a game, not a prescribed production pipeline. The author
// chooses the units, mechanisms, progression, milestones and dependency graph.
export const designSchema = z.strictObject({
  title,
  vision: detail,
  audience: detail,
  controls: detail,
  loop: detail,
  duration: detail,
  progression: detail,
  presentation: detail,
  architecture: architecture.optional(),
  studies: z.array(study).max(32).optional(),
  systems: z
    .array(
      z.strictObject({
        name: title,
        rules: detail,
        tuning: detail.optional(),
        transitions: detail.optional(),
      }),
    )
    .min(1)
    .max(16),
  playtest: z.array(detail).min(1).max(12),
  // Unlike the subjective playtest questions, each representative journey
  // must be demonstrated end-to-end in one continuous replay.
  journeys: z
    .array(z.strictObject({ item: id, route: detail }))
    .min(1)
    .max(12),
  items: z.array(item).min(1).max(48),
  stages: z.array(milestone).min(1).max(24),
})
export type Design = z.infer<typeof designSchema>
export const coverageSchema = z
  .array(
    z.strictObject({
      item: id,
      targets: z.array(z.int().min(0).max(31)).min(1).max(32),
      // Optional index of a real inventory size in the running game, not of a label.
      count: z.int().min(0).max(31).optional(),
    }),
  )
  .min(1)
  .max(16)
export type Coverage = z.infer<typeof coverageSchema>
// Set by the independent design reviewer, never accepted from the author.
const standard = z.strictObject({
  item: id,
  policy: z.enum(['all', 'endpoint', 'sample']),
  reason: detail,
  key: title.optional(),
  value: scalar.optional(),
  minimum: z.int().positive().max(256).optional(),
})
export type Standard = z.infer<typeof standard>
const challenge = z.strictObject({
  item: id,
  risk: detail,
  scenario: title,
  actions: z.array(title).min(1).max(32),
  key: title,
  value: scalar,
})
export type Challenge = z.infer<typeof challenge>
export const auditSchema = z.strictObject({
  standards: z.array(standard).max(48).optional(),
  challenges: z.array(challenge).max(3).optional(),
  gaps: z.array(detail).max(12),
  findings: z
    .array(
      z.strictObject({
        item: id,
        verdict: z.enum(['pass', 'missing', 'uncertain']),
        reason: detail,
      }),
    )
    .max(48),
})
export type Audit = z.infer<typeof auditSchema>
const record = z.strictObject({
  item: id,
  scope: z.enum(['observed', 'complete', 'sample', 'endpoint']),
  witnessed: z.array(id).max(256),
  samples: z.int().nonnegative(),
  actions: z.int().nonnegative(),
  routes: z.array(title).max(32),
})
export type Receipt = z.infer<typeof record>
const measurement = z.strictObject({
  id,
  value: z.number(),
  observations: z.int().positive(),
  routes: z.int().positive(),
  paths: z
    .array(
      z.strictObject({
        route: title,
        first: z.string().max(120),
        last: z.string().max(120),
        distinct: z.int().positive(),
        plateau: z.int().nonnegative(),
      }),
    )
    .max(20)
    .optional(),
})
export type Measurement = z.infer<typeof measurement>
const stageProof = z.strictObject({
  stage: id,
  criteria: CriteriaSchema,
  coverage: coverageSchema,
  readings: z
    .array(
      z.strictObject({
        target: z.int().min(0).max(31),
        value: z.union([z.string().max(1000), z.boolean(), z.number()]),
      }),
    )
    .min(1)
    .max(32),
  findings: auditSchema.shape.findings,
  receipts: z.array(record).max(48).optional(),
  measurements: z.array(measurement).max(32).optional(),
  challenges: z.array(challenge).max(72).optional(),
  files: z.array(title.max(4096)).max(64).optional(),
})
export const productionSchema = z.strictObject({
  request: z.string().min(1).max(combinedLimit),
  decisions: z.array(z.string().max(combinedLimit)).max(128),
  design: designSchema,
  standards: z.array(standard).max(48).optional(),
  lessons: z
    .array(z.strictObject({ stage: id, issue: detail, revision: z.int().positive() }))
    .max(32)
    .optional(),
  revision: z.int().positive(),
  proofs: z.array(stageProof).max(24),
})
export type Production = z.infer<typeof productionSchema>
export type StageProof = Production['proofs'][number]
