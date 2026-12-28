import { isDeepStrictEqual } from 'node:util'
import { EvidenceGap, preserveProduct, validateProduct } from './product.js'
import { CriteriaSchema, matches, measure, type Criteria } from '../core/criteria.js'
import type { Project, Evidence } from '../core/contracts.js'
import { agendaSchema, emptyBoard, revise, type Board } from './objectives.js'
import {
  productionSchema,
  type Audit,
  type Coverage,
  type Design,
  type Production,
} from './production-schema.js'
export type { StageProof, Coverage, Design, Production } from './production-schema.js'

function unique(ids: string[], label: string) {
  if (new Set(ids).size !== ids.length) throw Error(label + '不能重复')
}
export function productionBoard(p: Production): Board {
  validateProduct(p)
  const { items, stages } = p.design
  unique(
    items.map((i) => i.id),
    '内容 ID',
  )
  unique(
    items.map((i) => i.title),
    '内容名称',
  )
  const claims = stages.flatMap((s) => s.items)
  unique(claims, '阶段负责的内容')
  if (claims.length !== items.length || items.some((i) => !claims.includes(i.id)))
    throw Error('每项内容都必须由一个阶段负责，不能遗漏或引用未知内容。')
  unique(
    p.design.journeys.map((j) => j.item),
    '代表性体验的验收项',
  )
  if (p.design.journeys.some((j) => !claims.includes(j.item)))
    throw Error('每条代表性体验都要指向实际负责验收的内容 ID。')
  const board = revise(emptyBoard(), {
    reason: '制作计划第 ' + p.revision + ' 版',
    agenda: agendaSchema.parse(stages.map(({ id, title, after }) => ({ id, title, after }))),
  })
  board.revision = p.revision
  for (const proof of p.proofs) {
    const stage = stages.find((s) => s.id === proof.stage)
    if (!stage || board.done.includes(stage.id) || !stage.after.every((d) => board.done.includes(d)))
      throw Error('阶段记录与依赖不符，不能跳过尚未验证的阶段。')
    checkAudit(stage.items, { gaps: [], findings: proof.findings })
    for (const index of proof.coverage.flatMap((entry) => entry.targets)) {
      const target = proof.criteria.targets[index]
      const reading = proof.readings.find((r) => r.target === index)
      if (!target || !reading || !matches(target, reading.value))
        throw Error('验收记录缺失或与指标不符：' + stage.title)
    }
    board.done.push(stage.id)
  }
  return board
}

export function proposeDesign(
  previous: Production | undefined,
  design: Design,
  request: string,
  decisions: string[],
) {
  const p = productionSchema.parse({
    request: previous?.request ?? request,
    decisions,
    design,
    revision: (previous?.revision ?? 0) + 1,
    standards: previous?.standards,
    lessons: previous?.lessons,
    proofs: previous?.proofs ?? [],
  })
  if (previous) {
    for (const journey of previous.design.journeys)
      if (!design.journeys.some((j) => isDeepStrictEqual(j, journey)))
        throw Error('不能跳过或替换已约定的全程试玩：' + journey.route)
    for (const old of previous.design.items) {
      const next = design.items.find((i) => i.id === old.id)
      if (
        !next ||
        old.title !== next.title ||
        old.unit !== next.unit ||
        old.quantity > next.quantity ||
        old.acceptance !== next.acceptance
      )
        throw Error('不能删除、替换或降低已承诺的内容与验收要求：' + old.title)
      const done = previous.proofs.some((proof) => proof.coverage.some((c) => c.item === old.id))
      if (done && !isDeepStrictEqual(next, old))
        throw Error('已验收内容请追加新目标，不要改写原记录：' + old.title)
    }
    preserveProduct(previous, design)
    for (const { stage } of previous.proofs)
      if (
        !isDeepStrictEqual(
          previous.design.stages.find((s) => s.id === stage),
          design.stages.find((s) => s.id === stage),
        )
      )
        throw Error('已验收阶段不能改写：' + stage)
  }
  productionBoard(p)
  return p
}

export function checkAudit(items: string[], audit: Audit) {
  const gaps = [...audit.gaps]
  unique(
    audit.findings.map((f) => f.item),
    '评审核对项',
  )
  if (audit.findings.some((f) => !items.includes(f.item))) throw Error('评审包含本次清单外的内容。')
  for (const id of items) {
    const finding = audit.findings.find((f) => f.item === id)
    if (finding?.verdict !== 'pass') gaps.push(id + '：' + (finding?.reason ?? '缺少逐项核对'))
  }
  if (gaps.length) throw Error(gaps.join('；').slice(0, 1200))
}

// Only concrete, reproducible observations count. Neither a screenshot, a
// button count nor an aggregate written by the planner is gameplay evidence.
export function validateCoverage(
  p: Production,
  stage: string,
  criteria: Criteria,
  coverage: Coverage | undefined,
  project: Project,
) {
  const required = p.design.stages.find((s) => s.id === stage)?.items
  if (!required || !coverage || coverage.length !== required.length)
    throw Error('coverage 必须为本阶段每项内容分配独立验收目标。')
  unique(
    coverage.map((c) => c.item),
    '覆盖项',
  )
  const used = new Set<string>()
  for (const itemId of required) {
    const binding = coverage.find((c) => c.item === itemId)
    const item = p.design.items.find((i) => i.id === itemId)!
    if (!binding) throw Error('缺少内容验收：' + item.title)
    const observations = new Set<string>()
    const samples = new Set<string>()
    const byRoute = new Map<string, Set<number>>()
    for (const index of binding.targets) {
      const t = criteria.targets[index]
      if (!t || t.scenario === '*' || t.step === '*' || !['state', 'scene', 'text'].includes(t.metric))
        throw Error('每项内容须绑定不同的具体 state、scene 或 text 指标（从 0 编号）。')
      const identity = JSON.stringify([t.scenario, t.step, t.metric, t.key])
      if (used.has(identity)) throw Error('不能用同一观察结果重复验收不同内容。')
      used.add(identity)
      const route = project.scenarios.find((s) => s.id === t.scenario)
      const n = route?.steps.findIndex((s) => s.id === t.step) ?? -1
      if (!route || n < 0) throw Error('验收路线不存在：' + t.scenario + '/' + t.step)
      if (binding.count === index) continue
      const action = route.steps.slice(0, n + 1).findLastIndex((s) => !!(s.key || s.point || s.click))
      if (action < 1)
        throw Error(
          item.title +
            '：请在输入前先观察，再用操作后的结果验证内容。' +
            '初始值可留在 criteria，但不能加入 coverage.targets：' +
            index +
            '（' +
            t.scenario +
            '/' +
            t.step +
            '）',
        )
      if (t.metric === 'text') {
        const selector = (step: number) =>
          route.steps[step].probes[t.key] ?? route.steps[step].optionalProbes?.[t.key]
        if (!selector(n) || selector(n) !== selector(action - 1))
          throw Error(item.title + '：请在输入前后使用同名、相同选择器的探针。')
      }
      samples.add(JSON.stringify([t.scenario, action]))
      const actions = byRoute.get(t.scenario) ?? new Set<number>()
      actions.add(action)
      byRoute.set(t.scenario, actions)
      observations.add(JSON.stringify([t.metric, t.key, t.value]))
    }
    if (binding.count !== undefined) {
      const t = criteria.targets[binding.count]
      if (
        !binding.targets.includes(binding.count) ||
        t?.metric !== 'state' ||
        t.op !== 'eq' ||
        typeof t.value !== 'number' ||
        !Number.isInteger(t.value) ||
        t.value < item.quantity
      )
        throw Error(item.title + '：count 须绑定可读的实际内容数量，至少 ' + item.quantity + item.unit)
    }
    const minimum = binding.count === undefined ? item.quantity : Math.min(2, item.quantity)
    if (!samples.size) throw Error(item.title + '：内容数量本身不是玩法证据。')
    if (Math.min(samples.size, observations.size) < minimum)
      throw Error(item.title + '：逐个操作验证不同内容，或用 count 绑定实机数量并抽测至少两种不同结果。')
    if (
      p.design.journeys.some((j) => j.item === itemId) &&
      ![...byRoute.values()].some((actions) => actions.size > 1)
    )
      throw Error(
        item.title + '：全程试玩须在同一局连续操作并验证过程和结果，不能只测一次点击或拼接不同存档。',
      )
  }
  return coverage
}

export function verifyOutcomes(coverage: Coverage, criteria: Criteria, evidence: Evidence, design: Design) {
  for (const binding of coverage) {
    const results = new Set<string>()
    for (const index of binding.targets) {
      const t = criteria.targets[index]
      const capture = evidence.captures.find((c) => c.scenario === t.scenario)
      const n = capture?.frames.findIndex((f) => f.step === t.step) ?? -1
      const value = capture && n >= 0 ? measure(t, capture, capture.frames[n]) : undefined
      if (!capture || !matches(t, value)) throw Error('未实测到约定结果：' + binding.item)
      if (index === binding.count) {
        if (!Number.isInteger(value)) throw Error('库存不是整数：' + binding.item)
        continue
      }
      const frames = capture.frames
      const action = frames.slice(0, n + 1).findLastIndex((f) => !!f.input)
      const before = frames[action - 1]
      const prior = before && measure(t, capture, before)
      if (
        !before ||
        matches(t, prior) ||
        (prior === undefined && !(t.metric === 'text' && Object.hasOwn(before.probes, t.key)))
      )
        throw new EvidenceGap(
          binding.item +
            '：操作前后没有可核实的变化。' +
            t.scenario +
            '/' +
            t.step +
            ' 的 ' +
            t.key +
            '（指标 ' +
            index +
            '）。' +
            '保持不变的字段只作为 criteria 保护项，coverage 请绑定输入前后同一字段的变化。',
        )
      results.add(JSON.stringify([t.metric, t.key, value]))
    }
    const { quantity } = design.items.find((item) => item.id === binding.item)!
    if (results.size < (binding.count === undefined ? quantity : Math.min(2, quantity)))
      throw Error(binding.item + '：实机没有重现足够多的不同结果。')
  }
}

// Preserve measurable promises when leaving creation mode. A past visual
// review is not permission for another redesign. Milestone-specific targets
// expire at the end of the plan rather than locking unrelated future work.
export function replayContract(project: Pick<Project, 'production'>, prior?: Criteria) {
  const fixed = project.production?.proofs.flatMap((p) => p.criteria.targets) ?? []
  const targets = new Map([...fixed, ...(prior?.targets ?? [])].map((t) => [JSON.stringify(t), t]))
  if (!targets.size) return
  return CriteriaSchema.parse({ visual: false, targets: [...targets.values()] })
}

export function retainedCriteria(p: Production) {
  return CriteriaSchema.parse({
    visual: p.proofs.some((s) => s.criteria.visual),
    targets: p.proofs.flatMap((s) => s.criteria.targets),
  })
}
