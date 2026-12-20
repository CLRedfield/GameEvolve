import { isDeepStrictEqual } from 'node:util'
import type { Capture, Scenario } from '../browser/contracts.js'
import type { Evidence, Project } from '../core/contracts.js'
import { measure, matches } from '../core/criteria.js'
import { verifyRepeat } from '../core/review.js'
import { unsafe } from '../adapters/explore.js'
import type { Investigator } from './evidence.js'
import type { Attempt, Trail } from './contracts.js'
import type { Challenge, Scene } from './actions.js'
import { Frontier, fingerprint } from './frontier.js'
import { allowance, usage, playModeFor, type PlayUsage, type PlayMode } from './play-policy.js'

type Hooks = {
  boundary: () => Promise<void>
  shouldYield?: () => boolean
  record: (a: Attempt) => void
  update?: (spent: PlayUsage) => void
  remember?: (trail: Trail) => void
  trails?: () => Trail[]
}

export class Playtester {
  constructor(
    private unity: boolean,
    private hooks: Hooks,
    private spent = usage('auto'),
  ) {}
  get budget() {
    return allowance(this.spent, this.unity)
  }
  steer(selection: PlayMode | undefined, message: string) {
    if (playModeFor(selection, message) === 'off') {
      this.spent.mode = 'off'
      this.hooks.update?.(this.spent)
    }
  }
  private charge(key: Exclude<keyof PlayUsage, 'mode'>, episode = false) {
    this.spent[key]++
    if (episode) this.spent.episodes++
    this.hooks.update?.(this.spent)
  }
  probe(explore: boolean, steps = 0) {
    if (!this.budget.probes || (explore && !this.budget.explore))
      throw Error('未开启额外试玩或已用完定点测量预算。请使用已有证据或直接做必要的实验验收。')
    if (steps > this.budget.probeSteps) throw Error('定点测量超过本次步数限制，请改用必要的正式验收。')
    this.charge('probes')
  }
  review() {
    if (!this.budget.review) throw Error('不再额外调用画面评审，正式验收仍然保留。')
    this.charge('reviews')
  }

  async seek(probe: Investigator, base: Scene, project: Project, goal: Challenge) {
    const budget = this.budget
    if (!budget.searches) throw Error('当前任务不再允许自主探索。使用已验证路线，不要重复请求。')
    if (probe.routes.has(base.id) || project.scenarios.some((s) => s.id === base.id))
      throw Error('目标试玩需用新的场景 id。')
    if (base.steps.some((step) => step.samples))
      throw Error('目标探索使用单步采样；请在定点测量或正式回放中追踪时序。')
    if (base.steps.length >= 16) throw Error('请为试玩动作保留至少一个步骤。')
    if (goal.metric === 'state' && !base.state) {
      const initial = base.base ? project.scenarios.find((s) => s.id === base.base) : project.scenarios[0]
      if (!initial?.state) base = { ...base, state: '@auto' }
    }
    for (const action of [...base.steps, ...goal.moves]) {
      if (action.click && unsafe.test(action.click)) throw Error('自主试玩禁止账户、联机或持久化操作。')
      if (this.unity && action.drag_to) throw Error('Unity 仅支持已核实的按钮或项目驱动，不支持画布拖动。')
    }
    const start = probe.scene(base, project, true)
    const actions = probe.scene({ ...base, steps: goal.moves }, project, true).steps
    const step = (i: number, n: number) => ({
      ...actions[i],
      id: (n + 1 + ' · ' + actions[i].id).slice(0, 120),
    })
    const make = (moves: number[]): Scenario => ({ ...start, steps: [...start.steps, ...moves.map(step)] })
    const frontier = new Frontier(goal, start, actions, this.hooks.trails?.() ?? [], this.unity)
    const history: Attempt[] = []
    const target = (
      goal.metric +
      ' · ' +
      goal.key +
      ' ' +
      { eq: '=', gte: '≥', lte: '≤' }[goal.op] +
      ' ' +
      String(goal.value)
    ).slice(0, 300)
    const note = (moves: number[], result: Attempt['outcome'], detail: string) => {
      const attempt = {
        route: base.id,
        target,
        actions: moves.map((i) => actions[i].id),
        outcome: result,
        detail: detail.slice(0, 240),
      }
      frontier.learn(moves, result)
      history.push(attempt)
      this.hooks.record(attempt)
    }
    const at = this.spent.attempts
    const launches = this.spent.episodes
    const report = (evidence?: Evidence) => ({
      verified: !!evidence,
      history,
      evidence,
      recalled: frontier.recalled,
      attempts: this.spent.attempts - at,
      episodes: this.spent.episodes - launches,
    })
    this.charge('searches')
    // Reserve one fresh episode for proof, including on the last available attempt.
    const limit = at + Math.min(budget.attempts, this.unity ? 8 : 16)
    const room = () => this.spent.attempts < limit - 1
    while (room()) {
      const branch = frontier.take()
      if (!branch) break
      let current = branch
      let hit = false
      let interrupted: unknown
      const advance = async (capture: Capture) => {
        const observed = frontier.observe(capture, current)
        note(current.moves, observed.outcome, observed.detail)
        hit = observed.outcome === 'checking'
        // Release an active game before waiting on a pause. The preserved
        // frontier will reconstruct its prefix after the user's return.
        if (hit || !room() || this.hooks.shouldYield?.()) return
        const next = frontier.take(current.moves)
        if (!next) return
        try {
          await this.hooks.boundary()
        } catch (error) {
          interrupted = error
          throw error
        }
        this.charge('attempts')
        current = next
        return step(current.moves.at(-1)!, current.moves.length - 1)
      }
      const play = async (verify: boolean) => {
        await this.hooks.boundary()
        this.charge('attempts', true)
        try {
          return await probe.play(make(current.moves), false, verify ? undefined : advance)
        } catch (error) {
          if (interrupted) throw interrupted
          await this.hooks.boundary()
          if (this.unity && /Unity CLI|编译|缺失或未通过|Editor 版本|error CS/.test(String(error)))
            throw error
          return undefined
        }
      }
      const first = await play(false)
      if (!first) {
        note(current.moves, 'blocked', '输入未生效或回放失败，跳过这条路径。')
        continue
      }
      if (!hit) continue
      const again = await play(true)
      const repeat = again?.captures[0]
      const witness = (e: Evidence) => e.captures[0].frames.map((f) => fingerprint(f))
      if (
        !again ||
        !repeat ||
        verifyRepeat(first, again).length ||
        !isDeepStrictEqual(witness(first), witness(again)) ||
        !matches(goal, measure(goal, repeat, repeat.frames.at(-1)!))
      ) {
        note(current.moves, 'unstable', '复测未能重现状态和目标，未收录。')
        continue
      }
      probe.routes.set(base.id, make(current.moves))
      this.hooks.remember?.(frontier.remember(current.moves, base.id))
      note(current.moves, 'verified', '独立复测通过，路线可复用。')
      return report(again)
    }
    return report()
  }
}
