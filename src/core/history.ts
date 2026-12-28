import { createHash } from 'node:crypto'
import type { Dependencies, Evidence, FailureGate, Project, Proposal, Status } from './contracts.js'
import type { Criteria } from './targets.js'
import type { Sources } from './edits.js'
import { key } from './review.js'

type Decision = 'baseline' | 'accepted' | 'rejected'

// Match the draw across visual replays, not across routes or interactive
// previews. Never persist an implicit seed to a user's project recipe.
export function pairedScenes(scenes: Project['scenarios']) {
  return scenes.map((scene) => {
    if (scene.seed) return scene
    const key = JSON.stringify([scene.path, scene.id, scene.width, scene.height])
    const seed = 'visual-v1-' + createHash('sha256').update(key).digest('hex').slice(0, 16)
    return { ...scene, seed }
  })
}

export function round(
  index: number,
  data: Evidence,
  decision: Decision,
  reason: string,
  proposal?: Proposal,
  prototype = false,
  parent?: number,
  gate?: FailureGate,
) {
  const edits = proposal?.edits ?? []
  return {
    index,
    decision,
    parent,
    gate,
    ...(prototype && { prototype: true }),
    reason,
    edits,
    hypothesis: proposal?.hypothesis ?? '原版重复回放 · 建立基线',
    refinement: proposal?.refinement ?? '',
    changes: Object.fromEntries(edits.map((e) => [e.path, e.after.slice(0, 120)])),
    ...data,
    issues: data.issues.map((i) => ({ ...i, id: key(i) })),
  }
}

/** Only rejected proposals on the same source, rubric and objective remain ineligible. */
export function fingerprint(
  project: Project,
  files: Sources,
  change: Proposal,
  reference: string | null,
  contextPolicy: Pick<Dependencies, 'criteria' | 'objective' | 'method' | 'visualReview'>,
) {
  const edits = change.edits.map((e) => [e.path, e.before, e.after]).sort()
  const { goal, style, checks, questions, scenarios } = project
  // Zod fills defaults on parsing, so property insertion order can differ after restoring a checkpoint.
  const context = [
    // Old engines rejected candidates solely on stale, single-sided art notes.
    // Their hashes must not bar reconsideration under paired evaluation.
    'paired-review-v1',
    ...(contextPolicy.visualReview === 'preview' &&
    contextPolicy.criteria?.visual !== false &&
    contextPolicy.objective?.visual !== false
      ? ['manual-preview-v1']
      : []),
    files,
    goal,
    { ...style, reference },
    checks,
    questions,
    scenarios,
    edits,
    project.max_p95_ms,
    ...(contextPolicy.criteria ? [contextPolicy.criteria] : []),
    ...(contextPolicy.objective ? [contextPolicy.objective, contextPolicy.method] : []),
  ]
  const canonical = JSON.stringify(context, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((name) => [name, value[name]]),
        )
      : value,
  )
  return createHash('sha256').update(canonical).digest('hex')
}

// All stages share one immutable starting snapshot and a single round budget.
export class Journey {
  regression?: import('./regression.js').RegressionIndex
  original: Sources = {}
  rounds: ReturnType<typeof round>[] = []
  stages: {
    title: string
    start: number
    end: number
    status: Status
    reason: string
    criteria?: Criteria
    method?: Dependencies['method']
  }[] = []
  best = 0
  initialStyle?: Project['style']
  get used() {
    return Math.max(0, this.rounds.length - 1)
  }
}

export function proposalHistory(rounds: ReturnType<typeof round>[], memory: Project['memory']) {
  const history = rounds.map((round) => {
    const { hypothesis, decision, reason, refinement, changes, edits, visual, issues, prototype } = round
    // The latest rejected proposal still applies to the current base. Give the
    // author enough context to repair it, not the source of every old version.
    const repair =
      !prototype && round === rounds.at(-1) && decision === 'rejected'
        ? {
            review: String(visual.summary ?? '').slice(0, 1200),
            stateConflicts: round.stateConflicts,
            remaining: issues.slice(0, 8).map(({ scenario, step, message, target, kind }) => ({
              scenario,
              step,
              message: message.slice(0, 240),
              target: kind === 'answer' ? undefined : target.slice(0, 240),
            })),
            edits:
              edits.reduce((n, e) => n + e.before.length + e.after.length, 0) <= 16_000
                ? structuredClone(edits)
                : undefined,
          }
        : undefined
    return {
      hypothesis,
      decision,
      reason,
      gate: round.gate,
      refinement,
      changes,
      repair,
      prototype,
      ...(repair && visual.designCheck?.repairs.length && { designRepairs: visual.designCheck.repairs }),
    }
  })
  const previous = (memory ?? []).map(({ hypothesis, reason, gate }) => ({
    decision: 'rejected',
    gate,
    hypothesis,
    reason,
  }))

  return [...previous, ...history]
}
