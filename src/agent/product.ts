import { isDeepStrictEqual } from 'node:util'
import type { Evidence } from '../core/contracts.js'
import { measure } from '../core/criteria.js'
import type {
  Challenge,
  Design,
  Measurement,
  Production,
  Receipt,
  Standard,
  StageProof,
} from './production-schema.js'

export class EvidenceGap extends Error {}

export function graph(nodes: { id: string; needs?: string[] }[], label: string) {
  const edges = new Map(nodes.map((n) => [n.id, n.needs ?? []]))
  if (edges.size !== nodes.length) throw Error(label + ' ID 重复')
  const settled = new Set<string>()
  const visiting = new Set<string>()
  function visit(id: string) {
    if (settled.has(id)) return
    if (visiting.has(id)) throw Error(label + ' 循环依赖：' + id)
    const deps = edges.get(id)
    if (!deps) throw Error(label + ' 依赖不存在：' + id)
    visiting.add(id)
    for (const next of deps) visit(next)
    visiting.delete(id)
    settled.add(id)
  }
  for (const id of edges.keys()) visit(id)
  return edges
}

export function validateProduct(p: Production) {
  const { architecture, items, studies = [] } = p.design
  const entries = items.flatMap((i) => i.catalog ?? [])
  const modules = architecture?.modules ?? []
  graph(entries, '内容目录')
  const files = graph(
    modules.map((m) => ({ id: m.path, needs: m.needs })),
    '工程模块',
  )
  for (const m of modules) {
    if (m.kit && !/^ge-[a-z][a-z0-9_-]{0,55}\.mjs$/.test(m.path))
      throw Error('预制模块须使用新建的 ge-名称.mjs：' + m.path)
  }
  for (const item of items) {
    if (item.catalog && !item.generator && item.catalog.length !== item.quantity)
      throw Error(item.title + '：具名清单须与数量一致；程序生成请说明 generator 和组件。')
    for (const path of item.modules ?? []) if (!files.has(path)) throw Error('未登记的工程模块：' + path)
    const signals = new Set<string>()
    for (const e of item.catalog ?? []) {
      if (!item.generator && !e.signal) throw Error('手工条目需要可观察的 signal 和 value：' + e.id)
      const key = JSON.stringify([e.signal, e.value])
      if (e.signal && signals.has(key)) throw Error('不能用同一状态结果标识多个具名条目：' + e.id)
      signals.add(key)
      if (!!e.signal !== (e.value !== undefined)) throw Error(e.id + '：signal 和 value 必须成对出现')
    }
  }
  graph(studies, '体验研究')
  for (const s of studies) {
    if (!items.some((i) => i.id === s.item) || (s.min !== undefined && s.max !== undefined && s.max < s.min))
      throw Error('体验研究引用未知内容或阈值颠倒：' + s.id)
  }
  const known = new Set<string>()
  for (const rule of p.standards ?? []) {
    const item = items.find((i) => i.id === rule.item)
    if (!item || known.has(rule.item)) throw Error('独立验收项缺失或重复：' + rule.item)
    known.add(rule.item)
    if (rule.policy === 'endpoint' && (!rule.key || rule.value === undefined))
      throw Error('终点验收需要真实字段和值：' + rule.item)
    if (
      rule.policy === 'sample' &&
      item.quantity > 1 &&
      p.design.journeys.some((j) => j.item === item.id) &&
      (!rule.key || rule.value === undefined)
    )
      throw Error('抽测不能替代代表性体验，请为同局终点指定 key 和 value：' + rule.item)
    if (rule.policy === 'sample' && item.quantity > 1 && !rule.minimum)
      throw Error('抽测需要独立指定最少样本：' + rule.item)
  }
}

// Contract changes can add obligations; editing a design cannot silently
// replace earlier gates or reclassify an authored set as unbounded.
export function preserveProduct(old: Production, design: Design) {
  for (const item of old.design.items) {
    const next = design.items.find((i) => i.id === item.id)!
    if (
      item.catalog?.some((e) => !next.catalog?.some((n) => isDeepStrictEqual(n, e))) ||
      (item.generator && item.generator !== next.generator) ||
      (item.catalog && !item.generator && next.generator)
    )
      throw Error('不能替换已承诺的内容目录：' + item.id)
  }
  for (const s of old.design.studies ?? [])
    if (!design.studies?.some((n) => isDeepStrictEqual(s, n))) throw Error('不能撤销体验研究：' + s.id)
}

export function retainStandards(p: Production, incoming: Standard[] = []) {
  const rules = [...(p.standards ?? [])]
  for (const next of incoming) {
    const old = rules.find((s) => s.item === next.item)
    if (!old) rules.push(next)
    else if (
      old.policy !== next.policy ||
      old.key !== next.key ||
      old.value !== next.value ||
      (next.minimum ?? 0) < (old.minimum ?? 0)
    )
      throw Error('不能替换原验收契约：' + next.item)
    else if (next.minimum) rules[rules.indexOf(old)] = next
  }
  p.standards = rules
  validateProduct(p)
}

type Bindings = Pick<StageProof, 'criteria' | 'coverage'>[]
type Capture = Evidence['captures'][number]
function studyValue(study: NonNullable<Design['studies']>[number], routes: Capture[]): Measurement {
  const series = routes.map((c) =>
    c.frames.map((f) => f.state[study.key]).filter((v) => v !== undefined && v !== null),
  )
  if (series.some((a) => !a.length)) throw Error(study.id + '：路线缺少体验数据 ' + study.key)
  const values = series.flat()
  if (values.some((v) => typeof v === 'object')) throw Error(study.id + '：研究需使用可比较的标量')
  const ends = series.map((a) => a.at(-1))
  let value: number
  if (study.measure === 'changes') {
    if (series.some((a) => a.length < 2)) throw Error(study.id + '：比较变化至少需要两个时间点')
    value = series.reduce((n, a) => n + a.filter((v, i) => i && v !== a[i - 1]).length, 0)
  } else if (study.measure === 'distinct') value = new Set(values).size
  else if (study.measure === 'endings') value = new Set(ends).size
  else {
    if (values.some((v) => typeof v !== 'number')) throw Error(study.id + '：研究需要数值字段')
    const low = Math.min(...(values as number[])),
      high = Math.max(...(values as number[]))
    value = study.measure === 'min' ? low : study.measure === 'max' ? high : high - low
  }
  if (
    !Number.isFinite(value) ||
    (study.min !== undefined && value < study.min) ||
    (study.max !== undefined && value > study.max)
  )
    throw Error(
      study.id +
        '：' +
        study.question +
        ' 实测 ' +
        value +
        '，约定 ' +
        (study.min ?? '−∞') +
        ' 至 ' +
        (study.max ?? '∞'),
    )
  const paths = series.map((points, i) => {
    let streak = 0,
      plateau = 0
    for (let j = 1; j < points.length; j++) {
      streak = points[j] === points[j - 1] ? streak + 1 : 0
      plateau = Math.max(plateau, streak)
    }
    return {
      route: routes[i].scenario,
      first: String(points[0]).slice(0, 120),
      last: String(points.at(-1)).slice(0, 120),
      distinct: new Set(points).size,
      plateau,
    }
  })
  return { id: study.id, value, observations: values.length, routes: routes.length, paths }
}

// Count only consequences that follow distinct inputs. A sequential game
// can demonstrate a long arc without one model-authored assertion per frame.
export function inspectProduct(p: Production, bindings: Bindings, evidence: Evidence) {
  const receipts: Receipt[] = []
  const measurements: Measurement[] = []
  for (const { criteria, coverage } of bindings)
    for (const link of coverage) {
      const item = p.design.items.find((i) => i.id === link.item)!
      const rule = p.standards?.find((r) => r.item === item.id)
      const targets = link.targets.filter((i) => i !== link.count).map((i) => criteria.targets[i])
      const routes = evidence.captures.filter((c) => targets.some((t) => t.scenario === c.scenario))
      const changes = routes.flatMap((c) =>
        c.frames.flatMap((f, i) => (i && f.input ? [{ before: c.frames[i - 1], after: f, route: c }] : [])),
      )
      const witnessed: string[] = []
      const consumed = new Set<unknown>()
      for (const entry of item.catalog ?? []) {
        const key = entry.signal
        if (!key) continue
        const step = changes.find(
          (s) =>
            !consumed.has(s) &&
            Object.hasOwn(s.before.state, key) &&
            s.before.state[key] !== entry.value &&
            s.after.state[key] === entry.value,
        )
        if (step) {
          consumed.add(step)
          witnessed.push(entry.id)
        }
      }
      const results = new Set<string>(),
        operations = new Set<string>()
      let chain = 0,
        endpoint = false
      for (const t of targets) {
        const c = routes.find((r) => r.scenario === t.scenario)!
        const index = c.frames.findIndex((f) => f.step === t.step)
        const frames = c.frames.slice(0, index + 1)
        const input = frames.findLastIndex((f) => !!f.input)
        const observed = measure(t, c, frames[index])
        operations.add(JSON.stringify([c.scenario, input]))
        results.add(JSON.stringify([t.metric, t.key, observed]))
        if (
          rule?.key === t.key &&
          rule.value === observed &&
          t.metric === 'state' &&
          t.op === 'eq' &&
          frames.filter((f) => f.input).length >= (p.design.journeys.some((j) => j.item === item.id) ? 2 : 1)
        )
          endpoint = true
        if (t.metric === 'state' && observed === item.quantity && frames[0].state[t.key] === 0) {
          let n = 0
          for (const [i, f] of frames.entries()) {
            if (i && f.input && frames[i - 1].state[t.key] === n && f.state[t.key] === n + 1) n++
          }
          chain = Math.max(chain, n)
        }
      }
      const samples = Math.max(Math.min(operations.size, results.size), chain)
      const catalog = item.catalog && !item.generator
      const full = catalog ? witnessed.length === item.quantity : samples >= item.quantity
      if ((rule?.policy === 'endpoint' || (rule?.policy === 'sample' && rule.key)) && !endpoint)
        throw new EvidenceGap(item.title + '：缺少独立终点证据 ' + rule.key + '=' + rule.value)
      if (samples < (rule?.minimum ?? 1) && witnessed.length < (rule?.minimum ?? 1))
        throw new EvidenceGap(item.title + '：独立验收要求至少 ' + rule!.minimum + ' 个不同实测样本')
      if (!full && rule?.policy !== 'sample' && !(rule?.policy === 'endpoint' && endpoint && !catalog))
        throw new EvidenceGap(
          item.title +
            '：证据不足，仅核实 ' +
            (catalog ? witnessed.length : samples) +
            '/' +
            item.quantity +
            '；总量不能证明全程可达。请绑定逐项 signal/value、连续进展和终点，或由独立评审确认抽测范围。',
        )
      if (catalog && !full && witnessed.length < Math.min(item.quantity, Math.max(2, rule?.minimum ?? 0)))
        throw new EvidenceGap(item.title + '：目录抽测没有足够的具名实测结果')
      receipts.push({
        item: item.id,
        witnessed,
        samples,
        actions: changes.length,
        routes: routes.map((c) => c.scenario),
        scope: full
          ? catalog || chain === item.quantity
            ? 'complete'
            : 'observed'
          : rule?.policy === 'sample'
            ? 'sample'
            : 'endpoint',
      })
      for (const study of p.design.studies ?? []) {
        if (study.item === item.id) measurements.push(studyValue(study, routes))
      }
    }
  return { receipts, measurements }
}

export function checkChallenge(c: Challenge, capture: Capture) {
  const first = capture.frames[0]?.state[c.key],
    value = capture.frames.at(-1)?.state[c.key]
  if (
    capture.errors.length ||
    capture.frames.length !== c.actions.length + 1 ||
    value !== c.value ||
    first === undefined ||
    !capture.frames.some((f) => f.state[c.key] !== first)
  )
    throw Error(
      '独立复查失败：' +
        c.risk +
        '，' +
        c.key +
        ' 预期 ' +
        c.value +
        '，实测 ' +
        value +
        ' ' +
        (capture.errors[0] ?? ''),
    )
}
