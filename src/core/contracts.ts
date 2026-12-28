import { requestLimit } from '../messages.js'
import { z } from 'zod'
import { playModeSchema } from '../agent/play-policy.js'
import { productionSchema, type StageProof } from '../agent/production-schema.js'
import type { SkillProfile } from '../skill-options.js'
import { ScenarioSchema, type View, type Capture, type Discovery } from '../browser/index.js'

const Name = z.string().trim().min(1).max(120)
const Color = z.string().regex(/^#[\da-fA-F]{6}$/)
const Token = z.string().regex(/^--[a-zA-Z_][a-zA-Z0-9_-]*$/)
// A design is a description of a particular game view, never HTML, paths
// or permission to replace real controls with a screenshot.
const detail = z.string().trim().min(1).max(640)
export const designNotes = z.strictObject({
  composition: detail,
  buttons: detail,
  materials: detail,
  typography: detail,
  states: detail,
})
export const designFrame = z.strictObject({ scenario: Name, step: Name })
export type DesignFrame = z.infer<typeof designFrame>
export interface DesignRequest {
  scope?: import('../skill-options.js').VisualScope
  frame?: DesignFrame
  brief?: string
  illustration?: boolean
  required?: boolean
}
export interface DesignCheck {
  summary: string
  repairs: string[]
}
const StyleSchema = z.strictObject({
  concept: z.strictObject({ needed: z.boolean(), reason: z.string().min(1).max(200) }).optional(),
  version: z.int().positive().optional(),
  name: Name,
  brief: z.string().min(1),
  rules: z.array(Name).min(1),
  palette: z.record(Name, Color).default({}),
  reference: z.string().min(1).nullable().default(null),
  artworkKind: z.enum(['illustration', 'backdrop']).optional(),
  blueprint: designNotes.extend({ frame: designFrame }).optional(),
  artwork: z
    .string()
    .regex(/^ge-art-[a-f0-9]{64}\.webp$/)
    .optional(),
  alternatives: z.array(z.string()).default([]),
  refinements: z.array(z.string()).default([]),
})
const CheckSchema = z.strictObject({
  probe: Name,
  contrast: z.number().min(1).max(21).nullish(),
  min_font: z.number().positive().max(100).nullish(),
  min_target: z.number().positive().max(256).nullish(),
  color_token: Token.nullish(),
  font_token: Token.nullish(),
  colors: z.array(Color).default([]),
})
const Question = z.strictObject({ step: Name, prompt: z.string().min(1), answer: Name })

export const failureGate = z.enum([
  'duplicate',
  'edit',
  'replay',
  'regression',
  'objective',
  'visual',
  'layout',
  'review',
  'repeat',
  'redirect',
])
export type FailureGate = z.infer<typeof failureGate>

export const ProjectSchema = z
  .strictObject({
    production: productionSchema.optional(),
    name: Name,
    goal: z.string().trim().min(1).max(requestLimit),
    style: StyleSchema,
    notebook: z
      .strictObject({
        preferences: z.string().max(2000),
        locked: z.boolean().optional(),
        scouted: z.boolean().optional(),
      })
      .optional(),
    scenarios: z.array(ScenarioSchema).min(1).max(20),
    editable: z.array(z.string().min(1)).max(64),
    checks: z.array(CheckSchema).default([]),
    questions: z.array(Question).default([]),
    max_rounds: z.int().min(0).max(20).default(5),
    patience: z.int().min(1).max(10).default(2),
    max_p95_ms: z.number().positive().nullish(),
    memory: z
      .array(
        z.strictObject({
          key: z.string().regex(/^[a-f0-9]{64}$/),
          hypothesis: z.string(),
          reason: z.string(),
          gate: failureGate.optional(),
        }),
      )
      .max(50)
      .optional(),
  })
  .superRefine((p, ctx) => {
    const error = (message: string) => ctx.addIssue({ code: 'custom', message })
    const unique = (xs: string[]) => new Set(xs).size === xs.length
    if (!unique(p.scenarios.map((s) => s.id))) error('场景 id 不可重复')
    if (!unique(p.editable)) error('可编辑文件不可重复')
    const probes = new Set<string>(),
      steps = new Set<string>()
    for (const scene of p.scenarios) {
      if (!unique(scene.steps.map((s) => s.id))) error(scene.id + ' 的步骤 id 不可重复')
      for (const step of scene.steps) {
        steps.add(step.id)
        for (const key of Object.keys(step.probes)) probes.add(key)
        if (!scene.state && Object.keys(step.expect).length) error('状态断言需要配置 state 只读函数')
      }
    }
    if (p.checks.some((c) => !probes.has(c.probe))) error('checks 引用了未定义的探针')
    if (p.questions.some((q) => !steps.has(q.step))) error('questions 引用了未定义的步骤')
    if (!unique(p.checks.map((c) => c.probe))) error('同名探针应共用一份 check')
  })

export type Project = z.infer<typeof ProjectSchema>
const PathName = z.string().min(1).max(4096)
export const OptionsSchema = z.strictObject({
  create: z.boolean().optional(),
  playMode: playModeSchema.optional(),
  mode: z.enum(['pi', 'local', 'init']),
  access: z.enum(['auto', 'styles']).optional(),
  site: PathName.or(z.literal('')),
  output: PathName,
  config: PathName.optional(),
  goal: z.string().trim().min(1).max(requestLimit).optional(),
  rounds: z.int().min(0).max(20).optional(),
  patience: z.int().min(1).max(10).optional(),
  // A deliberate run override, unlike the new-project default above.
  stopAfter: z.int().min(1).max(10).optional(),
  maxP95Ms: z.number().positive().optional(),
  reducedMotion: z.boolean().optional(),
  muted: z.boolean().optional(),
  browser: z.enum(['chrome', 'msedge', 'chromium']).optional(),
  width: z.int().min(240).max(4096).optional(),
  height: z.int().min(200).max(4096).optional(),
  entry: PathName.optional(),
  state: Name.optional(),
  edit: z.array(PathName).max(64).optional(),
  entryGrant: PathName.optional(),
  video: z.boolean().optional(),
  design: z.enum(['keep', 'reset', 'auto']).optional(),
  preferences: z.string().trim().max(2000).optional(),
  feedback: z.string().trim().max(requestLimit).optional(),
  budgetMinutes: z.number().positive().optional(),
})
export type Options = z.infer<typeof OptionsSchema>
export type Style = z.infer<typeof StyleSchema>
export type Check = z.infer<typeof CheckSchema>
export interface Issue {
  scenario: string
  step: string
  probe: string
  kind: string
  message: string
  actual: string
  target: string
  shortfall?: number
}
export interface Edit {
  path: string
  before: string
  after: string
}
export interface Proposal {
  alternatives?: { name: string; edits: Edit[] }[]
  replan?: string
  prototype?: boolean
  hypothesis: string
  edits: Edit[]
  refinement: string
}
// The promotion gate only reads de-anonymised votes and same-round findings.
// The full text and observations remain in the report for manual inspection.
type Finding = { frame: number; category: string }
export interface Judgment {
  offset: number
  candidate_label: string
  votes: string[]
  findings_a: Finding[]
  findings_b: Finding[]
}
export interface Evidence {
  stateConflicts?: { scenario: string; step: string; keys: string[] }[]
  captures: Capture[]
  issues: Issue[]
  errors: string[]
  visual: Record<string, unknown> & {
    judgments?: Judgment[]
    designCheck?: DesignCheck
    buttonProof?: import('../browser/contracts.js').ButtonProof
    previewFrame?: { scene: number; step: number }
  }
}

export interface Model {
  configure?(request: string, latest?: string): Promise<SkillProfile>
  direct(
    view: View,
    discovery: Discovery,
    image: string,
    goal: string,
    files: Record<string, string>,
    state: string | null,
    feedback?: string,
  ): Promise<Project>
  concept?(project: Project, output: string, image: string, request?: DesignRequest): Promise<string | null>
  backdrop?(project: Project, output: string): Promise<string | null>
  matchDesign?(
    project: Project,
    output: string,
    screen: string,
    frame: DesignFrame,
    task: string,
    button?: string,
    priorRepairs?: string[],
  ): Promise<DesignCheck>
  review(
    project: Project,
    output: string,
    evidence: Evidence,
    best?: Evidence,
    questionsOnly?: boolean,
    visualScope?: import('../skill-options.js').VisualScope,
  ): Promise<void>
  propose(
    project: Project,
    output: string,
    best: Evidence,
    files: Record<string, string>,
    history: Record<string, unknown>[],
    remainingRounds?: number,
    repair?: Edit[],
    repairScreen?: string,
  ): Promise<Proposal>
}

export interface ConversationTurn {
  message: string
  reply?: string
  status: string
}

export type ConfirmImage = (
  service: string,
  subscription: boolean,
  correction?: string,
  backdrop?: boolean,
) => Promise<boolean>

export type ReplayProgress = {
  phase: 'replay'
  version: 'original' | 'candidate'
  repeat: boolean
  total: number
  completed: number
  scene?: string
  step?: string
}
export type RunProgress = ReplayProgress | import('../pi/progress.js').ModelProgress

export interface DesignDraft {
  frame: DesignFrame
  repairs: string[]
  edits: Edit[]
  scope: import('../skill-options.js').VisualScope
  artwork?: string
}

export interface RunHooks {
  artworkInput?: import('../studio/assets.js').ArtworkInput
  revision?: import('../studio/changes.js').RevisionRecord
  /** Host-verified extra route. Inherited by the frozen seed and all subsequent normal replays. */
  regression?: import('../browser/contracts.js').Scenario
  usage?: (summary: import('../storage/meter.js').UsageSummary) => void
  repairDraft?: (digest: string) => Promise<DesignDraft | undefined>
  pendingReview?: () => Promise<
    | {
        proposal: Proposal
        frame: DesignFrame
        reference: string
        artwork?: string
        scope?: import('../skill-options.js').VisualScope
      }
    | undefined
  >
  previewReady?: () => void
  stageVerified?: (project: Project, engine: 'web' | 'unity') => Promise<void>
  firstPlayable?: () => void
  references?: string[]
  progress?: (event?: RunProgress) => void
  origin?: string
  policy?: import('../storage/policy.js').Policy
  experience?: import('../agent/experience.js').Experience[]
  observed?: (events: import('../agent/experience.js').Experience[]) => void
  recalled?: (hints: string[]) => void
  lessons?: import('../agent/lessons.js').LessonInput[]
  suggest?: (draft: { title: string; detail: string }) => void
  inheritAccess?: boolean
  resolveFocus?: () => Promise<RunHooks['focus']>
  focus?: { image: string; description: string }
  controller?: import('../agent/control.js').Controller
  freezeSite?: boolean
  /** Independently verified targets carried across milestones, never an edit grant. */
  agreement?: import('./targets.js').Criteria
  baselinePair?: (project: Project, first: Evidence, repeat: Evidence) => void
  /** A user-specified, two-pass assertion for routes with no built-in checks. */
  fallbackCheck?: (first: Capture[], repeat: Capture[]) => void
  expectedWebRecipe?: string
  expectedInput?: string
  expectedSeed?: string
  frozen?: (input: { site: boolean; config: boolean; digest: string; seed?: string }) => void
  quality?: (data: import('./quality.js').Quality) => void
  checkpoint?: (valid: boolean) => void
  notes?: (memory: string) => void
  receipt?: (report: Record<string, unknown>) => void
  conversation?: ConversationTurn[]
  answer?: (value: string) => void
  outcome?: (value: string) => void
  steer?: (stage: string) => string[]
  hasSteering?: () => boolean
  changes?: (
    stats: import('./changes.js').ChangeStats,
    verified?: import('./edits.js').Sources,
    digest?: string,
  ) => void
  sealed?: (version: import('../storage/versions.js').Version, status: Status) => Promise<void>
  // A desktop policy covers a concept and at most one correction or clean plate.
  // An absent policy keeps the CLI's single-attempt behavior.
  approveImage?: 'auto' | ConfirmImage
}

export interface Dependencies extends RunHooks {
  productionStage?: {
    previous: Project
    final: boolean
    id: string
    confirm: (evidence: Evidence) => void
    verify: (
      evidence: Evidence,
      files: import('./edits.js').Sources,
      changed: string[],
      challenge: (test: import('../agent/production-schema.js').Challenge) => Promise<void>,
    ) => Promise<StageProof>
  }
  recoverRoute?: (evidence: Evidence) => Promise<Project['scenarios'] | undefined>
  prepareDesign?: (baseline: Evidence) => Promise<void>
  probeButton?: (steps: number, reserve: boolean) => boolean
  designFrame?: DesignFrame
  visualReview?: 'preview' | 'blind'
  localScan?: boolean
  method?: Required<import('../agent/method.js').Method>
  objective?: import('./criteria.js').Criteria
  adaptive?: boolean
  planner?: import('../pi/orchestrate.js').Planner
  strategy?: import('../agent/contracts.js').Strategy
  criteria?: import('./criteria.js').Criteria
  boundary?: (
    stage: string,
    info?: { round: number; accepted?: boolean; reason?: string; hypothesis?: string },
  ) => Promise<void>
  profile?: SkillProfile
  imageMode?: 'auto' | 'always' | 'off'
  model?: Model
  signal?: AbortSignal
  log: (message: string) => void
  report: (output: string, data: Record<string, unknown>) => Promise<void>
}
export type Status = 'passed' | 'partial' | 'failed'
