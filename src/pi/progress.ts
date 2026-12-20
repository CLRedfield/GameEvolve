import type { AgentEvent } from '@earendil-works/pi-agent-core'
import type { Thinking } from '../model-controls.js'

export type ModelProgress = {
  phase: 'waiting' | 'thinking' | 'generating' | 'skill' | 'reply'
  started: number
  updated: number
  idleSeconds: number
  characters: number
  reply?: string
}

// Some reasoning models produce no public events until after a long first
// reasoning pass. Once output begins the normal idle window applies.
export function firstResponseSeconds(seconds: number, effort: Thinking) {
  const factor = effort === 'max' || effort === 'xhigh' ? 3 : effort === 'high' ? 2 : 1
  return Math.min(3600, seconds * factor)
}

type Report = (event?: ModelProgress) => void
export class IdleTimeout extends Error {}

// Keep these error types independent of the model SDK. Importing the offline
// workbench (including the desktop startup path) must not load a provider.
export class ModelFailure extends Error {
  compact = false
  constructor(
    readonly kind: 'transient' | 'context' | 'length' | 'missing' | 'denied' | 'other',
    message: string,
  ) {
    super(message)
  }
}

export class ResponseWatch {
  private timer?: NodeJS.Timeout
  private budgetTimer?: NodeJS.Timeout
  private controller = new AbortController()
  private last = 0
  private current?: ModelProgress
  private closed = false
  readonly signal: AbortSignal
  constructor(
    private seconds: number,
    readonly field?: 'reply' | 'answer',
    private report?: Report,
    parent?: AbortSignal,
    remaining = Infinity,
  ) {
    this.signal = parent ? AbortSignal.any([parent, this.controller.signal]) : this.controller.signal
    const expire = () => this.controller.abort(Error('这次任务的时间已用完。可以调整时间预算后继续。'))
    if (remaining <= 0) expire()
    else if (remaining < 2 ** 31) this.budgetTimer = setTimeout(expire, remaining)
    this.arm(seconds)
  }
  private arm(seconds: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.controller.abort(new IdleTimeout('模型已连续 ' + seconds + ' 秒没有回应，本次请求已停止。'))
    }, seconds * 1000)
  }
  start(effort: Thinking) {
    this.signal.throwIfAborted()
    const idleSeconds = firstResponseSeconds(this.seconds, effort)
    this.arm(idleSeconds)
    this.current = { phase: 'waiting', started: Date.now(), updated: Date.now(), idleSeconds, characters: 0 }
    this.send(true)
  }
  private send(force: boolean) {
    if (!this.current || !this.report || this.closed || this.signal.aborted) return
    const now = Date.now()
    if (!force && now - this.last < 180) return
    this.last = now
    this.report({ ...this.current })
  }
  // ACP reports reasoning separately. Keep the idle watchdog alive without forwarding
  // private thoughts or unvalidated JSON to the renderer.
  activity(characters: number, answer?: string) {
    const view = this.current
    if (!view || this.closed || this.signal.aborted) return
    const prior = view.phase
    view.phase = answer !== undefined ? 'reply' : characters ? 'generating' : 'thinking'
    view.updated = Date.now()
    view.characters = characters
    if (answer !== undefined && this.field === 'answer') view.reply = answer.slice(0, 12000)
    if (characters && view.idleSeconds !== this.seconds) {
      this.arm(this.seconds)
      view.idleSeconds = this.seconds
    } else this.timer?.refresh()
    this.send(view.phase !== prior)
  }
  event = (event: AgentEvent) => {
    const view = this.current
    if (!view || this.closed || this.signal.aborted) return
    if (event.type === 'tool_execution_start' && event.toolName !== 'submit_result') {
      this.arm(this.seconds)
      view.phase = 'skill'
      view.updated = Date.now()
      view.idleSeconds = this.seconds
      this.send(true)
      return
    }
    if (event.type !== 'message_update') return
    const chunk = event.assistantMessageEvent
    if (!('contentIndex' in chunk)) return
    if ('delta' in chunk && chunk.delta === '') return
    const prior = view.phase
    const tool = chunk.partial.content[chunk.contentIndex]
    // Only show public chat text or the whitelisted answer field. Never
    // forward thinking blocks, other tool arguments, notes, drafts or errors.
    if (tool?.type === 'text' && this.field === 'answer') {
      view.reply = chunk.partial.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('\n')
        .slice(0, 12000)
      view.phase = 'reply'
    } else if (tool?.type === 'toolCall' && tool.name === 'submit_result') {
      if (chunk.type === 'toolcall_delta') view.characters += chunk.delta.length
      const reply = this.field && tool.arguments?.[this.field]
      if (typeof reply === 'string') {
        view.reply = reply.slice(0, this.field === 'answer' ? 12000 : 2400)
        view.phase = 'reply'
      } else view.phase = 'generating'
    } else view.phase = tool?.type === 'toolCall' ? 'skill' : 'thinking'
    // Start markers alone are not a response. A very long thinking pass may
    // still follow them without any public tokens.
    if (chunk.type.endsWith('_delta') || chunk.type.endsWith('_end')) {
      view.updated = Date.now()
      const seconds = view.phase === 'thinking' ? view.idleSeconds : this.seconds
      if (seconds === view.idleSeconds) this.timer?.refresh()
      else this.arm(seconds)
      view.idleSeconds = seconds
    }
    this.send(view.phase !== prior || chunk.type === 'toolcall_end' || chunk.type === 'text_end')
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    clearTimeout(this.budgetTimer)
    if (this.current) this.report?.()
  }
}
