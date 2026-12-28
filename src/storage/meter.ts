import { z } from 'zod'
import type { Usage } from '@earendil-works/pi-ai'

const count = z.int().nonnegative()
export const usageSchema = z.object({
  calls: count,
  limit: count,
  reported: count,
  input: count,
  output: count,
  cached: count,
  tokens: count,
  priced: count,
  usd: z.number().nonnegative(),
})
export type UsageSummary = z.infer<typeof usageSchema>

// Count attempts before dispatch (including retries). Providers that return
// no receipt, e.g. ACP, must not turn into a misleading "0 tokens, free".
export class Meter {
  private readonly current: UsageSummary
  constructor(
    limit: number,
    private readonly observe?: (value: UsageSummary) => void,
  ) {
    this.current = {
      calls: 0,
      limit,
      reported: 0,
      input: 0,
      output: 0,
      cached: 0,
      tokens: 0,
      priced: 0,
      usd: 0,
    }
  }
  remaining = () => this.current.limit - this.current.calls
  snapshot = () => ({ ...this.current })

  consume = () => {
    if (!this.remaining()) throw Error('已达本次模型调用上限 ' + this.current.limit + '，未发起更多请求。')
    this.current.calls++
    this.observe?.(this.snapshot())
  }

  record = (usage: Usage) => {
    const { input, output, cacheRead, cacheWrite, totalTokens, cost } = usage
    if (
      !totalTokens ||
      ![input, output, cacheRead, cacheWrite, totalTokens].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      return
    const s = this.current
    if (s.reported >= s.calls) return
    s.input += input
    s.output += output
    s.cached += cacheRead + cacheWrite
    s.tokens += totalTokens
    s.reported++
    if (
      cost &&
      Number.isFinite(cost.total) &&
      (cost.total > 0 || (cost.total === 0 && cost.totalFromProvider))
    ) {
      s.usd += cost.total
      s.priced++
    }
    this.observe?.(this.snapshot())
  }
}

export function describeUsage(s: UsageSummary) {
  const parts = ['模型调用 ' + s.calls + ' / ' + s.limit]
  if (s.reported)
    parts.push(
      s.tokens.toLocaleString('en-US') +
        ' tokens' +
        (s.reported === s.calls ? '' : '（' + s.reported + ' 次有统计）'),
    )
  if (s.priced)
    parts.push('参考 $' + s.usd.toFixed(4) + (s.priced === s.calls ? '' : '（' + s.priced + ' 次有价格）'))
  return parts.join(' · ')
}
