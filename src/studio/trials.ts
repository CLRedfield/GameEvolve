import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { privateText } from '../adapters/project.js'
import { ScenarioSchema, type Capture, type Scenario } from '../browser/contracts.js'
import type { Project } from '../core/contracts.js'
import { outcome } from '../core/quality.js'
import { fieldName, scenarioFor, type SavedTour } from './tours.js'
import {
  labPlan,
  experimentSchema,
  seeds,
  type LabOptions,
  type LabPlan,
  type Trial,
  type RouteOption,
} from './balance.js'
import { playSet, type TestSite } from './suite.js'

const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
type Option = RouteOption & { scene: Scenario }
type Source = { project: Project; tours?: SavedTour[] }

function sources({ project, tours }: Source) {
  const options: Option[] = []
  function add(key: string, label: string, scene: Scenario) {
    let disabled: string | undefined
    if (privateText.test(key) || privateText.test(label)) return
    if (!scene.steps.some((s) => s.key || s.click || s.point)) disabled = '没有输入'
    else if (scene.steps.length > 32) disabled = '超过 32 步'
    else if (!scene.state) disabled = '无状态读口'
    else if (privateText.test(JSON.stringify(scene))) disabled = '含敏感内容'
    options.push({
      key,
      label,
      steps: scene.steps.length,
      width: scene.width,
      height: scene.height,
      scene,
      disabled,
    })
  }
  for (const s of project.scenarios) add('route:' + s.id, s.id, s)
  for (const entry of tours ?? []) {
    if (!project.scenarios.some((s) => s.id === entry.tour.view)) continue
    add('tour:' + entry.id, '演示 · ' + entry.tour.title, scenarioFor(entry.tour, project.scenarios))
  }
  return options
}

export function labOptions(source: Source): LabOptions {
  const keys = new Set<string>()
  const offer = (key: string) => {
    if (fieldName.safeParse(key).success) keys.add(key)
  }
  for (const s of source.project.scenarios)
    for (const step of s.steps)
      for (const [key, value] of Object.entries(step.expect)) if (typeof value === 'number') offer(key)
  for (const p of source.project.production?.proofs ?? [])
    for (const t of p.criteria.targets)
      if (t.metric === 'state' && t.key && typeof t.value === 'number') offer(t.key)
  return { routes: sources(source).map(({ scene, ...meta }) => meta), fields: [...keys].slice(0, 80) }
}

// Bind a plan to the host's accepted routes, never to renderer-supplied
// inputs or selectors. Keep timing but remove outcome-specific assertions;
// ordinary project validation remains untouched.
export function prepareTrial(source: Source, input: LabPlan) {
  const plan = labPlan.parse(input)
  if (privateText.test(JSON.stringify(plan))) throw Error('实验说明或路线含疑似凭据。')
  const list = sources(source)
  const get = (key: string) => {
    const s = list.find((r) => r.key === key)
    if (!s || s.disabled) throw Error('策略不可用：' + (s?.disabled ?? '请重新选取路线'))
    return s
  }
  const view = get(plan.view).scene
  const strategies = plan.choices.map((k, i) => {
    const { scene, label } = get(k)
    if (scene.path !== view.path || scene.state !== view.state)
      throw Error('只能比较入口和状态读口相同的路线。')
    if ((scene.width !== view.width || scene.height !== view.height) && scene.steps.some((s) => s.point))
      throw Error('坐标操作不能换用不同尺寸的视口，请按统一尺寸录制。')
    const steps = scene.steps.map(({ id, expect, probes, optionalProbes, text, ...action }, n) => ({
      ...action,
      guarded: true,
      id: 'step-' + (n + 1),
    }))
    const parsed = ScenarioSchema.safeParse({ ...view, id: 'strategy-' + i, steps })
    if (!parsed.success) throw Error('策略含不支持的按键或坐标：' + label)
    return { label, scene: parsed.data, fingerprint: hash(parsed.data.steps) }
  })
  if (new Set(strategies.map((s) => s.fingerprint)).size !== strategies.length)
    throw Error('这些策略有完全相同的操作和时机，请更换路线。')
  const delay = strategies.reduce(
    (n, s) => n + s.scene.steps.reduce((t, a) => t + a.delay_ms + (a.hold_ms ?? 0), 0),
    0,
  )
  if (delay * (plan.training + plan.holdout + 2) > 240000)
    throw Error('计划内等待超过 4 分钟，请减少样本或缩短路线。')
  return { plan, view, strategies }
}

type Reading = Pick<Trial, 'steps' | 'at' | 'result' | 'reason' | 'value'>
export function readTrial(c: Capture, scene: Scenario, plan: LabPlan): Reading {
  const steps = c.frames.length
  const missing = (reason: string): Reading => ({ steps, result: 'error', reason })
  if (c.errors.length || !steps || c.frames.some((s, n) => scene.steps[n]?.id !== s.step)) {
    const detail = c.errors[0] || '未完成全部步骤'
    return missing(privateText.test(detail) ? '回放失败，已隐藏敏感内容' : detail.slice(0, 200))
  }
  let result: Reading['result'] = 'unknown',
    at = steps
  for (const [i, f] of c.frames.entries()) {
    const { win, loss } = outcome(f)
    if (win && loss) return missing('胜负标记冲突')
    if (win || loss) {
      at = i + 1
      result = win ? 'win' : 'loss'
      break
    }
  }
  if (result === 'unknown' && steps !== scene.steps.length) return missing('未完成策略，也没有读到结局')
  if (!scene.steps.slice(0, at).some((s) => s.click || s.point || s.key))
    return missing('发生输入前已读到结局')
  if (plan.metric === 'win')
    return result === 'unknown'
      ? missing('未识别明确胜负，不计为负')
      : { steps, at, result, value: result === 'win' ? 100 : 0 }
  const state = c.frames[at - 1].state
  const raw = Object.hasOwn(state, plan.field!) ? state[plan.field!] : undefined
  if (typeof raw !== 'number' || !Number.isFinite(raw) || Math.abs(raw) > 1e12)
    return missing('未读到范围内的数值：' + plan.field)
  return { steps, at, result, value: plan.metric === 'value' ? raw : Math.abs(raw - plan.target!) }
}

export async function runExperiment(
  settings: TestSite,
  digest: string,
  source: Source,
  input: LabPlan,
  progress?: (done: number, total: number) => void,
) {
  const { plan, view, strategies } = prepareTrial(source, input)
  const signature = strategies.map(({ scene, ...signature }) => signature)
  const id = hash([
    digest,
    plan,
    signature,
    view.path,
    view.width,
    view.height,
    view.state,
    view.muted,
    view.reduced_motion,
  ])
  const trials: Trial[] = []
  const pairs = seeds(plan)
  const total = (pairs.length + 2) * strategies.length
  let done = 0
  return playSet(
    settings,
    async (play) => {
      for (const [n, pair] of pairs.entries()) {
        // Rotate execution order between starts; persist in strategy order.
        const rows: Trial[] = []
        for (let offset = 0; offset < strategies.length; offset++) {
          const strategy = (offset + n) % strategies.length
          const scene = { ...strategies[strategy].scene, seed: pair.seed }
          const measure = async () => {
            settings.signal.throwIfAborted()
            const value = readTrial(
              await play(scene, (f) => {
                const { win, loss } = outcome(f)
                return !!win || !!loss
              }),
              scene,
              plan,
            )
            progress?.(++done, total)
            return value
          }
          let value = await measure()
          const rechecked = n === 0 || n === plan.training
          if (rechecked) {
            const repeat = await measure()
            if (!isDeepStrictEqual(value, repeat))
              value = {
                steps: value.steps,
                result: 'drift',
                reason: '同种子复测的结局、取样步骤或指标不一致',
              }
          }
          rows[strategy] = { strategy, ...pair, ...value, rechecked }
        }
        trials.push(...rows)
      }
      return experimentSchema.parse({
        plan,
        digest,
        id,
        time: Date.now(),
        view: { name: view.id, width: view.width, height: view.height },
        strategies: signature,
        trials,
      })
    },
    false,
  )
}
