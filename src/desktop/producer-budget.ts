import type { UsageSummary } from '../storage/meter.js'
import { remainingTime, stageLimit, type Episode } from '../studio/producer.js'

// Write a short lease *before* running. Normal completion returns its unused
// portion; a process crash charges only the outstanding lease, never the hours
// spent away from the app. The clock is monotonic, independent of wall time.
const leaseMs = 15000
export class ProducerBudget {
  private readonly start: number
  private readonly before: number
  private readonly calls: number
  private readonly limit: number
  private readonly duration: number
  private timer?: NodeJS.Timeout
  failure?: string
  constructor(
    private readonly episode: Episode,
    private readonly now = () => performance.now(),
  ) {
    this.start = now()
    this.before = episode.spentMs
    this.duration = remainingTime(episode)
    this.calls = episode.calls
    this.limit = stageLimit(episode)
    if (!this.duration) throw Error('制作时间已用完。')
    this.reserve()
  }
  private elapsed() {
    return Math.max(0, Math.ceil(this.now() - this.start))
  }
  private reserve() {
    const e = this.episode
    e.spentMs = this.before + Math.min(this.duration, this.elapsed())
    e.reservedMs = Math.min(this.before + this.duration, e.spentMs + leaseMs)
  }
  watch(save: () => void, stop: (error: Error) => void) {
    const expire = (reason: string) => {
      this.failure = reason
      stop(Error(reason))
    }
    const tick = () => {
      const remaining = this.duration - this.elapsed()
      if (remaining <= 0) return expire('已到制作计划的总时间上限。')
      this.timer = setTimeout(
        () => {
          this.reserve()
          try {
            save()
          } catch {
            return expire('未能保存制作预算，已停止。')
          }
          tick()
        },
        Math.min(leaseMs, remaining),
      )
      this.timer.unref()
    }
    tick()
  }
  charge(usage: UsageSummary, save: () => void) {
    // Meter.consume reports synchronously before dispatch. A failed write
    // must reject that request rather than allow an unrecorded model call.
    if (usage.calls + this.calls <= this.episode.calls) return
    if (usage.calls > this.limit || this.elapsed() >= this.duration)
      throw Error('制作额度已用完，未发送请求。')
    this.episode.calls = this.calls + usage.calls
    this.reserve()
    save()
  }
  settle() {
    clearTimeout(this.timer)
    this.reserve()
    delete this.episode.reservedMs
    if (!remainingTime(this.episode)) this.failure ??= '已到制作计划的总时间上限。'
  }
}
