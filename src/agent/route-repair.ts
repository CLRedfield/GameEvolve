import { unsafe } from '../adapters/explore.js'
import { ScenarioSchema } from '../browser/contracts.js'
import type { Evidence, Project } from '../core/contracts.js'

// A repair may replace one unverified selector in a newly authored scene.
// Never offer a configured/reused scenario, a failed assertion, an input
// that already ran, or a repeat failure for the model to "fix".
export function missedClick(project: Project, evidence: Evidence, authored: string[]) {
  const failed = evidence.captures.filter((c) => c.errors.length)
  if (failed.length !== 1 || failed[0].errors.length !== 1) return
  const capture = failed[0]
  const scene = project.scenarios.find((s) => s.id === capture.scenario)
  if (!scene || !authored.includes(scene.id) || evidence.captures.length !== project.scenarios.length) return
  const index = capture.frames.length
  const step = scene.steps[index]
  if (!step?.click || unsafe.test(step.click) || !capture.errors[0].startsWith(step.id + '：')) return
  const problem = capture.errors[0].slice(step.id.length + 1)
  if (!/^.*locator\.click:.*(?:Timeout|strict mode violation|not a valid selector)/i.test(problem)) return
  if (
    evidence.errors.some(
      (error) =>
        error !== scene.id + '：' + capture.errors[0] &&
        error !== '回放未完成：' + scene.id &&
        !scene.steps.slice(index).some((s) => error === '缺少步骤：' + scene.id + '/' + s.id),
    )
  )
    return
  const observed = index ? capture.frames[index - 1].interaction : capture.initial
  if (!observed) return
  const controls = observed.controls
    .filter(
      (c) =>
        c.ready && c.hint !== step.click && /^#[a-zA-Z_][\w-]{0,100}$/.test(c.hint) && !unsafe.test(c.hint),
    )
    .map((c) => c.hint)
  const choices = controls.filter((id) => controls.indexOf(id) === controls.lastIndexOf(id)).slice(0, 40)
  if (!choices.length) return
  return {
    problem: { scene: scene.id, step: step.id, missing: step.click, choices },
    repair(selector: string | null) {
      if (!selector || !choices.includes(selector)) return
      const fix = structuredClone(scene)
      // Recheck against the live DOM as well as the previous observation.
      fix.steps[index].click = selector
      fix.steps[index].guarded = true
      const checked = ScenarioSchema.parse(fix)
      return project.scenarios.map((s) => (s === scene ? checked : s))
    },
  }
}
