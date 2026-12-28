import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Capture, Frame } from '../browser/contracts.js'
import type { Evidence, Project } from './contracts.js'
import type { Criteria } from './criteria.js'
import type { ProjectInfo } from '../adapters/project.js'

const count = z.int().nonnegative()
const pointSchema = z.strictObject({
  issues: count,
  steps: count,
  visible: count,
  probes: count,
  ready: count,
  controls: count,
  p95: z.number().nonnegative().optional(),
  wins: count,
  losses: count,
  visual: z.enum(['candidate', 'tie', 'best']).optional(),
})
export const qualitySchema = z.strictObject({
  profile: z.string().length(64),
  before: pointSchema,
  retained: pointSchema,
})
export type Quality = z.infer<typeof qualitySchema>
export type Point = Quality['retained']

// Do not guess win/loss from a score, a zero-valued resource or gameOver alone.
export function outcome(frame: Frame) {
  let win = '',
    loss = ''
  for (const [path, v] of Object.entries(frame.state)) {
    const key = path.split('.').at(-1)!
    const owner = path.slice(0, -key.length)
    if (
      owner &&
      (!/(?:game|player|state|match|session|round|level|stage|main|run)/i.test(owner) ||
        /(?:opponent|enemy|rival|npc)/i.test(owner))
    )
      continue
    const status = /^(?:status|result|outcome|phase)$/i.test(key) && typeof v === 'string' ? v : ''
    if (
      (/^(?:lost|hasLost|failed)$/i.test(key) && v === true) ||
      /^(?:lost|defeat|failed|失败)$/i.test(status)
    )
      loss = path
    if ((/^(?:won|hasWon|victory)$/i.test(key) && v === true) || /^(?:won|victory|胜利)$/i.test(status))
      win = path
  }
  return { win, loss }
}

export function sustained(c: Capture) {
  return c.timing_ms !== null && (c.timing_samples ?? 0) >= 60 && (c.timing_span_ms ?? 0) >= 1000
}

function point(e: Evidence): Point {
  const p: Point = {
    issues: e.issues.filter((i) => i.kind !== 'visual').length,
    steps: 0,
    visible: 0,
    probes: 0,
    ready: 0,
    controls: 0,
    wins: 0,
    losses: 0,
  }
  let slowest = 0
  for (const c of e.captures) {
    for (const f of c.frames) {
      p.steps++
      for (const probe of Object.values(f.probes)) {
        p.probes++
        if (probe.visible && !probe.occluded && !probe.clipped) p.visible++
      }
      for (const button of f.interaction?.controls ?? []) {
        p.controls++
        if (button.ready) p.ready++
      }
    }
    slowest = Math.max(slowest, c.timing_ms ?? 0)
    const { win, loss } = outcome(c.frames.at(-1)!)
    if (win && !loss) p.wins++
    if (loss && !win) p.losses++
  }
  // Short menu probes are valid evidence of clicks, not a sustained FPS sample.
  if (slowest > 0 && e.captures.every(sustained)) p.p95 = slowest
  const { judgments, preference } = e.visual
  if (judgments?.length && (preference === 'candidate' || preference === 'tie' || preference === 'best'))
    p.visual = preference
  return p
}

// Fingerprint the test contract, not the result or the game revision. A new
// route, viewport, seed or assertion starts a different measurement series.
export function summarizeQuality(
  info: Pick<ProjectInfo, 'engine' | 'version'>,
  project: Project,
  criteria: Criteria | undefined,
  before: Evidence,
  after: Evidence,
): Quality | undefined {
  if (
    ![before, after].every(
      (e) =>
        !e.errors.length &&
        e.captures.length === project.scenarios.length &&
        e.captures.every((c, i) => !c.errors.length && c.frames.length === project.scenarios[i].steps.length),
    )
  )
    return
  const profile = createHash('sha256')
    .update(
      JSON.stringify([
        'quality-1',
        info.engine,
        info.version,
        project.scenarios,
        project.checks,
        project.questions,
        project.max_p95_ms ?? null,
        criteria ?? null,
      ]),
    )
    .digest('hex')
  return { profile, before: point(before), retained: point(after) }
}
