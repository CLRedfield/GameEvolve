import { type Criteria, measure, validateCriteria } from '../core/criteria.js'
import type { Project, Dependencies, Evidence } from '../core/contracts.js'
import type { Planner } from '../pi/orchestrate.js'
import { imagesFor } from '../pi/review.js'
import { resourceReads } from '../browser/site.js'
import { inspectProduct, retainStandards } from './product.js'
import { editorView } from './editing.js'
import {
  checkAudit,
  productionBoard,
  retainedCriteria,
  validateCoverage,
  verifyOutcomes,
  type Production,
  type Coverage,
  type StageProof,
} from './production.js'
import type { Frame } from '../browser/contracts.js'

export function restoreProduction(p: Production, project: Project) {
  const board = productionBoard(p)
  const guards = retainedCriteria(p)
  validateCriteria(guards, project)
  for (const proof of p.proofs) validateCoverage(p, proof.stage, proof.criteria, proof.coverage, project)
  return { board, guards }
}

type Auditor = NonNullable<Planner['auditProduction']>
export async function auditDesign(
  audit: Auditor,
  p: Production,
  images: string[],
  conversation?: Dependencies['conversation'],
) {
  const required = p.design.items.map((item) => item.id)
  const result = await audit(
    'design',
    {
      request: p.request,
      decisions: p.decisions,
      conversation,
      existingStandards: p.standards,
      design: p.design,
      required,
    },
    images,
  )
  checkAudit(required, result)
  if (result.challenges?.length) throw Error('独立操作须基于候选实机证据。')
  retainStandards(p, result.standards)
}

// A stage is a transaction. Prior commitments are replayed on the candidate,
// and independent content review sees source + actual observations, not the
// author's self-evaluation. Neither reviewer nor author can set completion.
export function stageGate(
  project: Project,
  previous: Project,
  stage: string,
  criteria: Criteria,
  coverage: Coverage | undefined,
  audit: Auditor,
  output: string,
): NonNullable<Dependencies['productionStage']> {
  const p = project.production!
  // The normal iteration engine deduplicates identical targets. A new
  // deliverable cannot earn credit for a test it has already passed.
  validateCriteria({ visual: false, targets: [...retainedCriteria(p).targets, ...criteria.targets] }, project)
  const links = validateCoverage(p, stage, criteria, coverage, project)
  const final = p.proofs.length + 1 === p.design.stages.length
  const all = [...p.proofs, { stage, criteria, coverage: links }]
  const required = (final ? all.flatMap((entry) => entry.coverage) : links).map((c) => c.item)
  const confirm = (evidence: Evidence) => {
    for (const entry of all) verifyOutcomes(entry.coverage, entry.criteria, evidence, p.design)
    return inspectProduct(p, all, evidence)
  }
  return {
    previous,
    final,
    id: stage,
    confirm,
    async verify(evidence, files, changed, challenge) {
      const observations = confirm(evidence)
      const modules = p.design.architecture?.modules ?? []
      const loaded = new Set(evidence.captures.flatMap((c) => [...(resourceReads.get(c) ?? [])]))
      for (const mod of modules) {
        if (mod.kit && (final || changed.includes(mod.path)) && !loaded.has(mod.path))
          throw Error('预制模块没有在游戏中加载：' + mod.path)
      }
      const shots: Frame[] = []
      const readings: StageProof['readings'] = []
      const routes = new Map(project.scenarios.map((route) => [route.id, route.steps]))
      const checks = (final ? all : all.slice(-1)).flatMap((entry) => {
        return entry.coverage.map((link) => ({
          item: link.item,
          results: link.targets.map((index) => {
            const t = entry.criteria.targets[index]
            const c = evidence.captures.find((s) => s.scenario === t.scenario)!
            const n = c.frames.findIndex((f) => f.step === t.step)
            const frame = c.frames[n]
            const observed = measure(t, c, frame)!
            if (entry.stage === stage) readings.push({ target: index, value: observed })
            const action = c.frames.slice(0, n + 1).findLastIndex((f) => !!f.input)
            if (action > 0 && !shots.includes(c.frames[action - 1])) shots.push(c.frames[action - 1])
            if (!shots.includes(frame)) shots.push(frame)
            return {
              expected: t,
              observed,
              inventory: link.count === index,
              inputs: c.frames.slice(0, n + 1).map((f, i) => {
                const s = routes.get(c.scenario)![i]
                return {
                  step: f.step,
                  input: f.input,
                  control: s.key ?? s.point ?? s.click ?? undefined,
                  value: i === action - 1 || i === n ? measure(t, c, f) : undefined,
                }
              }),
            }
          }),
        }))
      })
      // Include early decisions and late outcomes rather than just the last UI.
      const frames =
        shots.length <= 6
          ? shots
          : Array.from({ length: 6 }, (_, i) => shots[Math.round((i * (shots.length - 1)) / 5)])
      const sources = final ? files : Object.fromEntries(changed.map((path) => [path, files[path]]))
      const prior = p.proofs.flatMap((proof) => proof.challenges ?? [])
      const auditResult = await audit(
        'play',
        {
          request: p.request,
          decisions: p.decisions,
          design: p.design,
          required,
          final,
          checks,
          standards: p.standards,
          ...observations,
          prior,
          controls: [...routes].map(([scenario, steps]) => ({
            scenario,
            actions: steps
              .filter((s) => s.click || s.key || s.point)
              .map((s) => [s.id, s.click ?? s.key ?? s.point]),
          })),
          frames: frames.map((f) => ({
            scenario: evidence.captures.find((c) => c.frames.includes(f))?.scenario,
            step: f.step,
          })),
          ...editorView(sources, 42000),
        },
        imagesFor(output, frames, null),
      )
      checkAudit(required, auditResult)
      if (auditResult.standards?.length) throw Error('实机评审不能改写独立验收标准。')
      const challenges = auditResult.challenges ?? []
      for (const test of challenges) {
        if (!required.includes(test.item)) throw Error('独立复查指向未知内容：' + test.item)
      }
      // Additional routes never enter the author's original proposal. Retain
      // them as release guards; a passing review alone cannot satisfy them.
      for (const test of [...(final ? prior : []), ...challenges]) await challenge(test)
      return {
        stage,
        coverage: links,
        criteria,
        readings,
        ...observations,
        challenges,
        files: changed,
        findings: auditResult.findings.filter((f) => links.some((link) => link.item === f.item)),
      }
    },
  }
}
