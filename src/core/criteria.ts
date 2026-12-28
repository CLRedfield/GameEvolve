import { responseTime } from './timeline.js'
import { isDeepStrictEqual } from 'node:util'
import type { Criteria } from './targets.js'
export { CriteriaSchema, type Criteria } from './targets.js'
import type { Capture, Frame } from '../browser/contracts.js'
import type { Evidence, Project } from './contracts.js'

type Target = Criteria['targets'][number]
type Value = Target['value'] | undefined

const labels = {
  p95: '帧间隔 P95 (ms)',
  response_ms: '输入后首次观测到字段变化 (ms)',
  ready: '可操作控件数',
  scene: '活动场景',
  component: '已采样组件数',
  state: '状态',
  text: '文案',
  font: '字号',
  width: '宽度',
  height: '高度',
}

export function matches(rule: Pick<Target, 'op' | 'value' | 'upper'>, value: unknown) {
  if (rule.op === 'eq') return rule.value === value
  if (typeof value !== 'number' || typeof rule.value !== 'number') return false
  if (rule.op === 'lte') return value <= rule.value
  return value >= rule.value && (rule.op !== 'between' || value <= rule.upper!)
}

const selected = (pattern: string, id: string) => pattern === '*' || pattern === id
const applies = (t: Target, scenario: string, step: string) =>
  selected(t.scenario, scenario) && selected(t.step, step)

// A creation proof usually stores its checks separately from the button
// sequence. Count applicable checks per step, including wildcard targets.
export function stateAndTextChecks(
  project: Project,
  scene: Project['scenarios'][number],
  contract?: Criteria,
) {
  const targets = (
    contract?.targets ??
    project.production?.proofs.flatMap((p) => p.criteria.targets) ??
    []
  ).filter((t) => t.metric === 'state' || t.metric === 'text')
  return scene.steps.reduce(
    (count, s) =>
      count +
      Object.keys(s.expect).length +
      Object.keys(s.text).length +
      targets.filter(
        (t) => applies(t, scene.id, s.id) && !Object.hasOwn(t.metric === 'state' ? s.expect : s.text, t.key),
      ).length,
    0,
  )
}

export function preservesScene(
  criteria: Criteria | undefined,
  scenario: string,
  frame: Frame,
  previous: Frame,
) {
  const scene = previous.world?.scene
  if (!scene || frame.world?.scene === scene) return true
  return !!criteria?.targets.some(
    (t) => t.metric === 'scene' && applies(t, scenario, frame.step) && matches(t, frame.world?.scene),
  )
}

/** A new key is allowed only with a matching explicit target; removing a key
 * or changing an unrelated field (including a nested value) is never implied. */
export function unexpectedState(
  criteria: Criteria | undefined,
  scenario: string,
  frame: Frame,
  previous: Frame,
) {
  const changed: string[] = []
  for (const key of new Set([...Object.keys(previous.state), ...Object.keys(frame.state)])) {
    if (!Object.hasOwn(frame.state, key)) {
      changed.push(key)
      continue
    }
    const value = frame.state[key]
    if (Object.hasOwn(previous.state, key) && isDeepStrictEqual(previous.state[key], value)) continue
    const rules = criteria?.targets.filter(
      (t) => t.metric === 'state' && t.key === key && applies(t, scenario, frame.step),
    )
    if (!rules?.length || !rules.every((rule) => matches(rule, value))) changed.push(key)
  }
  return changed
}

export function preservesState(...args: Parameters<typeof unexpectedState>) {
  return unexpectedState(...args).length === 0
}

export function measure(t: Pick<Target, 'metric' | 'key'>, capture: Capture, frame: Frame): Value {
  if (t.metric === 'scene') return frame.world?.scene || undefined
  if (t.metric === 'component') return frame.world?.nodes.filter((n) => n.components.includes(t.key)).length
  if (t.metric === 'response_ms') return responseTime(capture.frames, capture.frames.indexOf(frame), t.key)
  if (t.metric === 'p95') return capture.timing_ms ?? undefined
  if (t.metric === 'state') {
    if (!Object.hasOwn(frame.state, t.key)) return
    const value = frame.state[t.key]
    return typeof value === 'object' ? undefined : value
  }
  if (t.metric === 'ready') return frame.interaction?.controls.filter((item) => item.ready).length
  if (!Object.hasOwn(frame.probes, t.key)) return
  const p = frame.probes[t.key]
  if (!p.visible || p.clipped || p.occluded) return
  // Measuring the outer box of a scroll viewport does not prove that all its text is visible.
  if (p.scrollable && t.metric === 'text') return
  return t.metric === 'font' ? p.font_size : p[t.metric]
}

function describe(t: Target) {
  switch (t.op) {
    case 'eq':
      return '= ' + JSON.stringify(t.value)
    case 'between':
      return t.value + ' – ' + t.upper
    case 'lte':
      return '≤ ' + t.value
    case 'gte':
      return '≥ ' + t.value
  }
}

/** Reject unobservable or overlapping checks instead of counting an empty set
 * as a success. An existing expect/text assertion is still enforced by replay. */
export function validateCriteria(criteria: Criteria, project: Project) {
  const occupied = new Set<string>()
  for (const t of criteria.targets) {
    let count = 0
    for (const scene of project.scenarios) {
      if (!selected(t.scenario, scene.id)) continue
      for (const step of scene.steps) {
        if (!selected(t.step, step.id)) continue
        const key = JSON.stringify([scene.id, step.id, t.metric, t.key])
        if (occupied.has(key)) throw Error('重复的验收目标：' + key)
        occupied.add(key)
        if (t.metric === 'response_ms') {
          if (!scene.state || scene.steps[0] === step || !(step.click || step.key || step.point))
            throw Error('响应指标需要只读状态、前一采样与确定的输入步骤：' + key)
        } else if (t.metric === 'state') {
          if (!scene.state) throw Error(scene.id + ' 未指定只读状态接口，无法核实 ' + t.key)
          if (Object.hasOwn(step.expect, t.key) && !matches(t, step.expect[t.key]))
            throw Error('验收目标与已有状态断言冲突：' + key)
        } else if (!['p95', 'ready', 'scene', 'component'].includes(t.metric)) {
          if (!Object.hasOwn(step.probes, t.key) && !Object.hasOwn(step.optionalProbes ?? {}, t.key))
            throw Error('找不到验收探针：' + key)
          if (
            t.metric === 'text' &&
            Object.hasOwn(step.text, t.key) &&
            !String(t.value).includes(step.text[t.key])
          )
            throw Error('验收目标与已有文本断言冲突：' + key)
        }
        count++
        if (t.metric === 'p95') break
      }
    }
    if (!count) throw Error('未匹配到验收场景/步骤：' + t.scenario + '/' + t.step)
  }
}

function* readings(t: Target, captures: Capture[]) {
  for (const capture of captures) {
    if (!selected(t.scenario, capture.scenario)) continue
    for (const frame of capture.frames) {
      if (!selected(t.step, frame.step)) continue
      const value = measure(t, capture, frame)
      yield { scenario: capture.scenario, step: frame.step, value, ok: matches(t, value) }
      if (t.metric === 'p95') break
    }
  }
}

export function assess(criteria: Criteria, evidence: Evidence) {
  for (const t of criteria.targets) {
    const probe = t.key === '*' ? labels[t.metric] : t.key
    for (const { scenario, step, value, ok } of readings(t, evidence.captures)) {
      if (ok) continue
      if (value === undefined && (t.metric === 'p95' || t.metric === 'ready')) {
        evidence.errors.push(scenario + '/' + step + '：未采集到' + labels[t.metric])
        continue
      }
      const actual = value === undefined ? '未检出或不可见' : JSON.stringify(value).slice(0, 1002)
      const target = describe(t)
      const shortfall =
        typeof value === 'number' && typeof t.value === 'number'
          ? Math.min(
              Number.MAX_SAFE_INTEGER,
              Math.abs(value - (t.upper !== undefined && value > t.upper ? t.upper : t.value)),
            )
          : undefined
      evidence.issues.push({
        scenario,
        step,
        probe,
        kind: 'target:' + t.metric,
        actual,
        target,
        shortfall,
        message: probe + ' · ' + labels[t.metric] + ' 目标 ' + target + '，实测 ' + actual,
      })
    }
  }
}

/** Permit changes to an inline handler only where a direct #id click
 * demonstrates the requested state or text change. Preserve action identity,
 * links, role, disabled state, hit testing and unrelated controls. */
export function exercisedControls(criteria: Criteria, project: Project, before: Capture[], after: Capture[]) {
  const verified = new Set<string>()
  project.scenarios.forEach((scene, index) => {
    for (const [n, step] of scene.steps.entries()) {
      if (!step.click || !/^#[a-zA-Z_][a-zA-Z_0-9-]*$/.test(step.click)) continue
      const first = before[index]?.frames[n],
        next = after[index]?.frames[n]
      if (!first || !next) continue
      if (
        criteria.targets.some(
          (t) =>
            (t.metric === 'state' || t.metric === 'text') &&
            applies(t, scene.id, step.id) &&
            !matches(t, measure(t, before[index], first)) &&
            matches(t, measure(t, after[index], next)),
        )
      )
        verified.add(JSON.stringify([scene.path, step.click]))
    }
  })
  return verified
}

/** Small, bounded summary for delivery. Each configured opening contributes
 * measurements, not a vote by the author or a claim about player preferences. */
export function measurements(criteria: Criteria, captures: Capture[]) {
  return criteria.targets.map((t) => {
    let count = 0,
      passed = 0,
      numeric = 0,
      sum = 0,
      min = Infinity,
      max = -Infinity
    for (const { value, ok } of readings(t, captures)) {
      count++
      if (ok) passed++
      // A game can render a distance as a pure decimal in the HUD instead of
      // exposing a read hook. Keep the assertion textual; expose only a bounded
      // numeric aggregate (not arbitrary HUD strings) to the summary.
      const amount =
        t.metric === 'text' && typeof value === 'string' && /^-?\d{1,7}(?:\.\d{1,4})?$/.test(value)
          ? Number(value)
          : value
      if (typeof amount !== 'number') continue
      numeric++
      min = Math.min(min, amount)
      max = Math.max(max, amount)
      sum += amount
    }
    return {
      metric: t.metric,
      key: t.key,
      step: t.step,
      count,
      passed,
      ...(numeric && numeric === count && { min, max, mean: sum / numeric }),
    }
  })
}
