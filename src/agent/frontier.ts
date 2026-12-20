import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Capture, Frame, Scenario, Step } from '../browser/contracts.js'
import { matches, measure } from '../core/criteria.js'
import { outcome } from '../core/quality.js'
import type { Challenge } from './actions.js'
import type { Attempt, Trail } from './contracts.js'

const signature = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)

// Keep time in the exact replay witness. For search only, a changing clock
// should not turn a blocked action into an unlimited supply of new states.
export function fingerprint(f: Frame, search?: Challenge) {
  return signature([
    Object.entries(f.state)
      .filter(
        ([key]) =>
          !search || key === search.key || !/(^|\.)(?:elapsed|timer|time|frame|fps|clock)$/i.test(key),
      )
      .sort(([a], [b]) => a.localeCompare(b)),
    f.world?.scene,
    f.world?.nodes.map((n) => JSON.stringify([n.path, n.components])).sort(),
    f.interaction?.controls
      .filter((c) => c.ready)
      .map((c) => c.key)
      .sort(),
    Object.entries(f.probes).map(([key, p]) => [key, p.visible, p.text]),
  ])
}

function distance(value: unknown, goal: Challenge) {
  return typeof value === 'number' && typeof goal.value === 'number' ? Math.abs(value - goal.value) : Infinity
}

export type Branch = { moves: number[]; distance: number; prefix?: string[] }
const input = ({ id, ...step }: Step) => step

// Keep the frontier in memory, not the game. Entries reference a validated
// prefix, never a save-state, scene object, DOM handle or model-generated code.
export class Frontier {
  private queue: Branch[] = []
  private seen = new Set<string>()
  private utility: number[]
  private key: string
  private ids: string[]
  private preferred?: string[]
  private depth: number
  private baseLength: number
  private root?: string[]
  private marks: string[] = []
  private finished = false

  constructor(
    private goal: Challenge,
    start: Scenario,
    moves: Step[],
    trails: Trail[],
    unity: boolean,
  ) {
    this.baseLength = start.steps.length
    this.depth = Math.min(16 - this.baseLength, goal.depth)
    const { id, steps, ...view } = start
    this.key = signature([unity, view, steps.map(input), goal.metric, goal.key, goal.op, goal.value])
    this.ids = moves.map((s) => signature(input(s)))
    this.utility = moves.map(() => 0)
    const path = trails.find((t) => t.key === this.key)?.path
    if (
      goal.approach !== 'novice' &&
      goal.history !== 'ignore' &&
      path &&
      path.length <= this.depth &&
      path.every((k) => this.ids.includes(k))
    )
      this.preferred = path
    this.add([], Infinity)
  }
  get recalled() {
    return !!this.preferred
  }
  remember(moves: number[], label: string): Trail {
    return { key: this.key, path: moves.map((i) => this.ids[i]), label }
  }
  learn(moves: number[], result: Attempt['outcome']) {
    const i = moves.at(-1)!
    if (result === 'progress') this.utility[i]++
    if (['lost', 'blocked', 'stalled', 'unstable'].includes(result)) this.utility[i]--
  }
  private visit(f: Frame) {
    const cell = fingerprint(f, this.goal)
    if (this.seen.has(cell)) return false
    this.seen.add(cell)
    return true
  }
  private add(moves: number[], distance: number, prefix?: string[]) {
    if (moves.length >= this.depth) return
    const unique = new Set<string>()
    for (const [i, id] of this.ids.entries()) {
      if (!unique.has(id)) this.queue.push({ moves: [...moves, i], distance, prefix })
      unique.add(id)
    }
  }
  // Branch-local observations are append-only. Only hash new frames; a
  // different episode must reproduce every prior step before it can extend.
  observe(capture: Capture, { moves, prefix }: Branch): Pick<Attempt, 'outcome' | 'detail'> {
    const { goal, baseLength } = this
    const frames = capture.frames
    if (frames.length !== baseLength + moves.length) throw Error('采样帧不完整')
    const marks = [...this.marks, ...frames.slice(this.marks.length).map((f) => fingerprint(f))]
    this.marks = marks
    const before = frames[baseLength - 1]
    const current = frames.at(-1)!
    if (!this.root) {
      this.root = marks.slice(0, baseLength)
      this.visit(before)
    }
    if (!isDeepStrictEqual(marks.slice(0, -1), prefix ?? this.root))
      return { outcome: 'unstable', detail: '重返分支时前序状态发生变化，不扩展此路径。' }
    if (matches(goal, measure(goal, capture, before))) {
      this.finished = true
      return { outcome: 'stalled', detail: '起点已满足目标，无法证明后续动作有效。' }
    }
    const value = measure(goal, capture, current)
    const failed = outcome(current).loss
    if (failed && !(goal.metric === 'state' && goal.key === failed && matches(goal, value)))
      return { outcome: 'lost', detail: '触发失败状态：' + failed }
    if (matches(goal, value)) return { outcome: 'checking', detail: '首次达到目标，正在独立复测。' }
    if (Object.entries(current.state).some(([k, v]) => v === true && /(?:^|\.)(?:is)?gameOver$/i.test(k)))
      return { outcome: 'miss', detail: '回合已结束，未达到目标。' }
    if (!this.visit(current)) return { outcome: 'stalled', detail: '回到已见状态或没有可测变化。' }
    const gap = distance(value, goal)
    const closer = gap < distance(measure(goal, capture, frames.at(-2)!), goal)
    this.add(moves, gap, marks)
    return {
      outcome: closer ? 'progress' : 'miss',
      detail:
        value === undefined
          ? '尚未读到目标。'
          : '实测 ' + String(value) + (closer ? '，更接近目标。' : '，保留其他选择。'),
    }
  }
  take(current?: number[]) {
    if (this.finished) return
    if (!current) this.marks = []
    const preferred = (b: Branch) =>
      Number(!!this.preferred && b.moves.every((i, n) => this.ids[i] === this.preferred![n]))
    const pattern = (b: Branch) => {
      if (!this.goal.pattern) return 0
      const repeats = b.moves.slice(0, -1).filter((i) => i === b.moves.at(-1)).length
      return this.goal.pattern === 'repeat' ? repeats : -repeats
    }
    const score = (b: Branch) => this.utility[b.moves.at(-1)!]
    const continues = (b: Branch) => isDeepStrictEqual(b.moves.slice(0, -1), current)
    this.queue.sort((a, b) => {
      const depth = a.moves.length - b.moves.length
      if (this.goal.approach === 'novice') return depth // visible order, no history
      const gap = a.distance - b.distance
      const history = (preferred(b) - preferred(a)) * (this.goal.history === 'avoid' ? -1 : 1)
      const exploit = history || pattern(b) - pattern(a) || gap || score(b) - score(a)
      return this.goal.approach === 'explore'
        ? depth || exploit
        : exploit || Number(continues(b)) - Number(continues(a)) || depth
    })
    if (current && this.queue.length && !continues(this.queue[0])) return
    return this.queue.shift()
  }
}
