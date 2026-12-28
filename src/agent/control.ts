import { combinedLimit } from '../messages.js'
import { randomUUID } from 'node:crypto'
import { strategyFor } from './actions.js'
import {
  commandSchema,
  workflowSchema,
  type Command,
  type Fact,
  type Step,
  type Question,
  type Strategy,
  type Workflow,
  type Trail,
} from './contracts.js'

export type Activity = Pick<Step, 'title' | 'tool' | 'optional'>

// A delegated decision is useful within this run, not a standing preference.
// The button sets delegated explicitly; also recognise a short free-text skip.
function delegate(text: string) {
  return /^(?:跳过(?:这个问题)?|略过|都可以|都行|你定|你决定|你看着办|(?:这个问题)?(?:交给|由)?(?:你|agent)(?:自行|自己|来)?决定|skip|youdecide)$/i.test(
    text.replace(/[\s，。,！!.]/g, ''),
  )
}

function mergeKnowledge(existing: Fact[], updates: Fact[]) {
  const facts = new Map<string, Fact>()
  for (const f of [...existing, ...updates]) {
    const key = f.topic + ':' + f.title
    facts.delete(key)
    facts.set(key, f)
  }
  return [...facts.values()].slice(-64)
}

// Durable state contains bounded descriptions and human decisions, never closures,
// file contents, pending edits or a model transcript. Resume always re-observes the retained version.
export class Controller {
  private state: Workflow
  private wake?: () => void
  private started = false
  constructor(
    private signal: AbortSignal,
    private publish: (next: Workflow, transient?: boolean) => void,
    previous?: Workflow,
    knowledge: Fact[] = [],
    first?: Command,
    trails?: Trail[],
  ) {
    this.state = previous
      ? structuredClone(previous)
      : {
          goal: '',
          strategy: 'auto',
          steps: [],
          events: [],
          answers: [],
          knowledge: structuredClone(knowledge),
          trails: trails?.slice(-12),
          readonly: true,
        }
    this.state.waited = 0
    this.state.waitingSince = undefined
    this.state.paused = false
    this.state.pauseRequested = false
    this.state.readonly = true
    if (first?.kind === 'answer') this.accept(first)
    for (const step of this.state.steps) {
      if (step.status === 'running' && !(step.tool === 'ask' && this.state.question)) {
        step.status = 'failed'
        step.result = '上次中断，将从保存点重新核对'
      }
    }
  }
  get current(): Readonly<Workflow> {
    return this.state
  }
  get waitMs() {
    return this.state.waited ?? 0
  }
  private commit(transient = false) {
    const value = workflowSchema.parse(this.state)
    this.publish(value, transient)
  }
  decisions(board: NonNullable<Workflow['board']>, method?: Workflow['method']) {
    this.state.board = board
    this.state.method = method
    this.commit()
  }
  production(value: NonNullable<Workflow['production']>, board: NonNullable<Workflow['board']>) {
    this.state.production = value
    this.state.board = board
    this.commit()
  }
  contract(guards: NonNullable<Workflow['guards']>, unfinished?: Workflow['unfinished']) {
    this.state.guards = guards
    this.state.unfinished = unfinished
    this.commit()
  }
  attempt(result: import('./contracts.js').Attempt) {
    this.state.playtests = [...(this.state.playtests ?? []), result].slice(-24)
    this.commit()
  }
  playUsage(usage: import('./play-policy.js').PlayUsage) {
    this.state.usage = { ...usage }
    this.commit()
  }
  remember(trail: Trail) {
    this.state.trails = [...(this.state.trails ?? []).filter((t) => t.key !== trail.key), trail].slice(-12)
    this.commit()
  }
  private note(text: string) {
    this.state.events.push(text.slice(0, 600))
    this.state.events = this.state.events.slice(-96)
  }
  guide(messages: string[]) {
    if (!messages.length) return
    const s = this.state
    for (const message of messages) {
      const next = strategyFor(undefined, message)
      // A read-only instruction holds for the rest of this task, including restarts.
      if (s.strategy !== 'plan' && next !== 'auto') s.strategy = next
    }
    s.guidance = [...(s.guidance ?? []), ...messages].slice(-32)
    this.note(s.strategy === 'plan' ? '收到新引导 · 后续仅规划，不再试改' : '收到新引导 · 调整剩余工作')
    this.commit()
  }
  async begin(goal: string, strategy: Strategy) {
    this.state.goal = goal.slice(0, combinedLimit)
    if (!this.state.guidance?.length) this.state.strategy = strategy
    this.started = true
    if (this.state.steps.length) this.note('恢复任务 · 从有效版本核对未完成工作')
    if (this.state.question) {
      this.state.waitingSince = Date.now()
      this.commit()
      await this.wait()
    } else this.commit()
    await this.boundary()
  }
  private async wait() {
    while (this.state.paused || this.state.question) {
      this.signal.throwIfAborted()
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          this.wake = undefined
          reject(this.signal.reason)
        }
        this.wake = () => {
          this.signal.removeEventListener('abort', abort)
          this.wake = undefined
          resolve()
        }
        this.signal.addEventListener('abort', abort, { once: true })
      })
    }
    this.signal.throwIfAborted()
  }
  private accept({ id, text: answer, delegated }: Extract<Command, { kind: 'answer' }>) {
    const s = this.state
    const q = s.question
    if (!q || q.id !== id) throw Error('这条问题已经处理，请查看最新进度。')
    const skipped = delegated || delegate(answer)
    s.answers.push({ question: q, answer, ...(skipped ? { delegated: true } : {}) })
    if (!skipped) {
      s.knowledge = mergeKnowledge(s.knowledge, [
        { topic: '偏好', title: q.prompt.slice(0, 80).trim(), detail: answer.slice(0, 1000).trim() },
      ])
    }
    s.question = undefined
    const step = s.steps.find((v) => v.status === 'running' && v.tool === 'ask')
    if (step) {
      step.status = 'done'
      step.result = answer.slice(0, 1600)
    }
    this.endWait()
    this.note('已收到回答 · ' + q.prompt)
  }
  private endWait() {
    this.state.waited =
      (this.state.waited ?? 0) + Math.max(0, Date.now() - (this.state.waitingSince ?? Date.now()))
    this.state.waitingSince = undefined
  }
  command(input: Command) {
    const cmd = commandSchema.parse(input)
    if (!this.started || this.signal.aborted) throw Error('任务当前不可操作。')
    const prev = this.state
    const s = (this.state = structuredClone(prev))
    try {
      if (cmd.kind === 'answer') {
        this.accept(cmd)
      } else if (cmd.kind === 'skip') {
        const step = s.steps.find((v) => v.id === cmd.id)
        if (!step || !step.optional || step.status !== 'pending') throw Error('只能跳过还没开始的可选步骤。')
        step.status = 'skipped'
        step.result = '用户跳过'
        this.note('跳过 · ' + step.title)
      } else if (cmd.kind === 'pause') {
        if (s.question || s.paused) throw Error('当前已在等待。')
        s.pauseRequested = true
      } else {
        if (s.question) throw Error('请先回答当前问题。')
        if (s.paused) this.endWait()
        s.pauseRequested = false
        s.paused = false
      }
      this.commit()
    } catch (error) {
      this.state = prev
      throw error
    }
    if (!s.paused && !s.question) this.wake?.()
  }
  async boundary() {
    this.signal.throwIfAborted()
    if (this.state.pauseRequested) {
      this.state.pauseRequested = false
      this.state.paused = true
      this.state.waitingSince = Date.now()
      this.commit()
    }
    if (this.state.paused || this.state.question) await this.wait()
  }
  plan(reason: string, actions: Activity[]) {
    const pending = actions.map((a) => ({
      id: randomUUID(),
      title: a.title,
      tool: a.tool,
      optional: a.optional,
      status: 'pending' as const,
    }))
    const history = this.state.steps.filter((s) => s.status !== 'pending')
    this.state.steps = [...history, ...pending].slice(-80)
    if (reason) this.note(reason)
    this.commit()
    return pending.map((s) => s.id)
  }
  async start(id: string) {
    await this.boundary()
    const step = this.state.steps.find((s) => s.id === id)
    if (!step || step.status === 'skipped') return false
    if (step.status !== 'pending') throw Error('计划已变化，请重新规划。')
    step.status = 'running'
    if (step.tool === 'experiment') this.state.readonly = false
    // The pending plan is already durable. Read-only tool starts and progress
    // lines can be published without rewriting the complete desktop history.
    this.commit(step.tool !== 'experiment')
    return true
  }
  complete(id: string, result: string, failed = false) {
    const step = this.state.steps.find((s) => s.id === id)
    if (step && step.status === 'running') {
      step.status = failed ? 'failed' : 'done'
      step.result = result.slice(0, 1600)
      this.commit()
    }
  }
  event(value: string) {
    this.note(value)
    this.commit(true)
  }
  async ask(question: Omit<Question, 'id'>) {
    await this.boundary()
    if (this.state.strategy === 'direct') throw Error('直接执行不允许中断提问。')
    if (this.state.answers.length >= 24) throw Error('已达本任务提问上限。')
    this.state.question = { ...question, id: randomUUID() }
    this.state.waitingSince = Date.now()
    this.commit()
    await this.wait()
    return this.state.answers.at(-1)!.answer
  }
  learn(updates: Fact[]) {
    if (!updates.length) return
    const explicit = new Set(this.state.answers.map((v) => v.question.prompt.slice(0, 80).trim()))
    const changes = updates.filter(
      (f) =>
        !(f.topic === '偏好' && explicit.has(f.title)) &&
        !this.state.knowledge.some(
          (v) => v.topic === f.topic && v.title === f.title && v.detail === f.detail,
        ),
    )
    if (!changes.length) return
    this.state.knowledge = mergeKnowledge(this.state.knowledge, changes)
    this.commit()
  }
}
