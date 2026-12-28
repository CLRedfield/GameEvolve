import { z } from 'zod'

const name = z.string().min(1).max(120)
const coordinate = z.int().nonnegative()
const gameKey = /^(?:Arrow(?:Left|Right|Up|Down)|Space|[a-zA-Z0-9])$/
export const motion = {
  hold_ms: z.int().min(16).max(2000).optional(),
  with_keys: z.array(z.string().regex(gameKey)).min(1).max(2).optional(),
  drag_to: z.tuple([coordinate, coordinate]).optional(),
}
const state = z.record(z.string(), z.json())

export const ViewSchema = z.strictObject({
  id: name,
  seed: name.optional(),
  path: name.default('index.html'),
  width: z.int().min(240).max(4096),
  height: z.int().min(200).max(4096),
  reduced_motion: z.boolean().default(false),
  muted: z.boolean().default(true),
})

export const StepSchema = z
  .strictObject({
    id: name,
    click: name.nullable().default(null),
    key: name.nullable().default(null),
    point: z.tuple([coordinate, coordinate]).nullable().default(null),
    ...motion,
    // Speculative moves retain their stricter input guard even after route reuse.
    guarded: z.boolean().optional(),
    wait_for: name.nullable().default(null),
    delay_ms: z.int().min(0).max(10_000).default(100),
    expect: state.default({}),
    probes: z.record(name, z.string()).default({}),
    // A new feature may not exist in the original build. Missing optional
    // selectors are evidence, not a waiver of existing probes or assertions.
    optionalProbes: z.record(name, z.string().min(1).max(512)).optional(),
    text: z.record(name, z.string()).default({}),
  })
  .refine(
    (step) => [step.click, step.key, step.point].filter(Boolean).length <= 1,
    '每步最多指定一种输入：click、key 或 point',
  )
  .superRefine((s, ctx) => {
    const reject = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (s.drag_to && (!s.point || !s.hold_ms)) reject('拖动需要起点 point 和时长 hold_ms')
    if (s.hold_ms && !s.key && !s.drag_to) reject('持续操作只支持按键或拖动')
    if (s.with_keys && (!s.key || !s.hold_ms)) reject('组合按键需要 key 和 hold_ms')
    if (s.key && (s.guarded || s.hold_ms)) {
      const keys = [s.key, ...(s.with_keys ?? [])]
      if (!gameKey.test(s.key) || new Set(keys.map((k) => k.toLowerCase())).size !== keys.length)
        reject('游戏按键只支持不重复的方向键、字母、数字和空格')
    }
  })
  .refine(
    (step) => Object.keys(step.optionalProbes ?? {}).every((key) => !Object.hasOwn(step.probes, key)),
    '可选探针与已有探针重名',
  )
  .refine(
    (step) => Object.keys(step.text).every((key) => Object.hasOwn(step.probes, key)),
    'text 引用了未定义的探针',
  )

export const ScenarioSchema = ViewSchema.extend({
  state: name.nullable().default(null),
  steps: z.array(StepSchema).min(1),
}).refine(
  (s) =>
    s.steps.every((step) =>
      [step.point, step.drag_to].every((p) => !p || (p[0] < s.width && p[1] < s.height)),
    ),
  'point 或 drag_to 超出视口',
)

const bounds = { x: z.number(), y: z.number(), width: z.number(), height: z.number() }

// Optional evidence for structural redesigns. No input values or control captions are needed.
export const InteractionSchema = z.strictObject({
  width: z.number().positive(),
  height: z.number().positive(),
  opaque: z.boolean(),
  dismissedDialog: z.literal(true).optional(),
  controls: z.array(
    z.strictObject({
      ...bounds,
      key: z.string(),
      hint: z.string(),
      ready: z.boolean(),
      binding: z.string().optional(),
      dialog: z.enum(['inside', 'blocked']).optional(),
      viewport: z.enum(['fits', 'cut']).optional(),
    }),
  ),
  regions: z.array(z.strictObject(bounds)),
})

export const ProbeSchema = z.strictObject({
  ...bounds,
  text: z.string(),
  color: z.string(),
  background: z.string(),
  font_size: z.number(),
  clipped: z.boolean(),
  scrollable: z.literal(true).optional(),
  occluded: z.boolean(),
  behindDialog: z.literal(true).optional(),
  visible: z.boolean(),
})

// A bounded structural observation, never component fields, input values or raw HTML.
export const WorldSchema = z.strictObject({
  scene: z.string().max(120),
  nodes: z
    .array(z.strictObject({ path: z.string().max(180), components: z.array(z.string().max(64)).max(8) }))
    .max(24),
  truncated: z.boolean(),
})
export type World = z.infer<typeof WorldSchema>

export const FrameSchema = z.strictObject({
  step: z.string(),
  image: z.string(),
  world: WorldSchema.optional(),
  state,
  probes: z.record(z.string(), ProbeSchema),
  interaction: InteractionSchema.optional(),
  time_ms: z.int(),
  input_ms: z.int().nonnegative().optional(),
  input: z.enum(['click', 'key', 'point', 'drag']).optional(),
})

export const CaptureSchema = z.strictObject({
  scenario: z.string(),
  frames: z.array(FrameSchema),
  initial: InteractionSchema.optional(),
  opening: WorldSchema.optional(),
  errors: z.array(z.string()),
  video: z.string().nullable(),
  timing_ms: z.number().nullable(),
  timing_samples: z.int().nonnegative().optional(),
  timing_span_ms: z.number().nonnegative().optional(),
  duration_ms: z.int(),
})

const control = z.strictObject({
  ...bounds,
  label: z.string(),
  selector: z.string(),
  ready: z.boolean().optional(),
})
export const DiscoverySchema = z.strictObject({
  driverInputs: z
    .array(z.enum(['PressKey', 'SetKey']))
    .max(2)
    .optional(),
  world: WorldSchema.optional(),
  route: z
    .strictObject({
      steps: z
        .array(
          z.strictObject({
            label: name,
            selector: name,
            target: name.optional(),
          }),
        )
        .min(1)
        .max(5),
      image: z.literal('explore.png'),
    })
    .optional(),
  title: z.string(),
  controls: z.array(control),
  canvases: z.array(control),
  state_candidates: z.array(z.string()),
  state_fields: z.array(z.string().max(120)).max(24).optional(),
  image: z.string().nullable(),
  errors: z.array(z.string()),
})

export type View = z.infer<typeof ViewSchema>
export type Step = z.infer<typeof StepSchema>
export type Scenario = z.infer<typeof ScenarioSchema>
export type Probe = z.infer<typeof ProbeSchema>
export type Interaction = z.infer<typeof InteractionSchema>
export const buttonPoses = ['normal', 'focus', 'hover', 'pressed'] as const
export const buttonSelector = z.string().regex(/^#[A-Za-z][\w-]{0,99}$/)
export const buttonProof = z.object({
  selector: buttonSelector,
  hashes: z.array(z.string().regex(/^[0-9a-f]{64}$/)).length(buttonPoses.length),
})
export type ButtonProof = z.infer<typeof buttonProof>
export function buttonImage(frame: string, pose: (typeof buttonPoses)[number]) {
  if (!/^evidence\/round-\d+\/\d+\/\d+\.png$/.test(frame)) throw Error('不是实机验收画面')
  return frame.slice(0, -4) + '-button-' + pose + '.png'
}
export type Frame = z.infer<typeof FrameSchema>
export type Capture = z.infer<typeof CaptureSchema>
export function emptyCapture(scenario: string): Capture {
  return { scenario, frames: [], errors: [], video: null, timing_ms: null, duration_ms: 0 }
}
// Pull the next local action only after the previous one has been observed.
// The callback cannot issue scripts, change the entry or open a second game.
export type ReplayOptions = {
  speculative: boolean
  captured?: (scene: string, step: string) => void
  // Only for speculative trials. A partial capture cannot pass formal review.
  until?: (frame: Frame) => boolean
  // Optional in-memory evidence for local comparisons, never an external page handle.
  observe?: (current: Capture, shot: () => Promise<Buffer>) => Promise<void>
  next?: (capture: Capture) => Promise<Step | undefined>
}
export type Discovery = z.infer<typeof DiscoverySchema>
export type Channel = 'chrome' | 'msedge' | 'chromium'
