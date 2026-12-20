import { z } from 'zod'

export const playModeSchema = z.enum(['auto', 'off', 'light', 'deep'])
export type PlayMode = z.infer<typeof playModeSchema>
export const playModes = {
  auto: ['自主决定', '由 Agent 按证据选择是否探索 · Web 至多 2 个目标 / Unity 1 个'],
  off: ['关闭试玩', '不做额外探索或定点试玩，保留正式验收'],
  light: ['轻量试玩', '1 个目标 · Web 最多 9 次 / Unity 6 次本地尝试'],
  deep: ['深入试玩', '仅本次 · Web 最多 3 个目标 / Unity 2 个目标'],
} as const

// Text may withdraw a permission, never grant or increase one.
const veto =
  /(?:不(?:要|用|必|需|许|想)?|别|禁止|关闭|跳过|停[止下]|取消|无需|避免)[^，。；\n]{0,12}(?:试玩|游玩|试跑|通关|探索|玩游戏|点击|进入游戏)|只(?:看|检查|评审|观察)首屏|\b(?:no|skip|without|stop|never|don.t|do not)\s+(?:\w+\s+){0,2}play.?test/i
export function playModeFor(selection: PlayMode = 'auto', text = ''): PlayMode {
  const instruction = text.replace(/["“「『\x60][^"”」』\x60\n]*["”」』\x60]/g, '').trim()
  if (veto.test(instruction)) return 'off'
  return selection
}

const count = z.int().nonnegative().max(128)
export const playUsageSchema = z.strictObject({
  mode: playModeSchema,
  searches: count,
  probes: count,
  attempts: count,
  episodes: count,
  reviews: count,
})
export type PlayUsage = z.infer<typeof playUsageSchema>
export function usage(mode: PlayMode): PlayUsage {
  return { mode, searches: 0, probes: 0, attempts: 0, episodes: 0, reviews: 0 }
}

// Attempts charge one newly explored edge OR an independent verification.
// A new episode always consumes at least one of these attempts.
export function allowance(u: PlayUsage, unity: boolean) {
  const caps = {
    auto: { attempts: unity ? 8 : 14, searches: unity ? 1 : 2, probes: 2 },
    off: { attempts: 0, searches: 0, probes: 0 },
    light: { attempts: unity ? 6 : 9, searches: 1, probes: 2 },
    deep: { attempts: unity ? 12 : 24, searches: unity ? 2 : 3, probes: 3 },
  }[u.mode]
  const limit = caps.attempts
  const probes = Math.max(0, caps.probes - u.probes)
  const searches = limit - u.attempts < 2 ? 0 : Math.max(0, caps.searches - u.searches)
  const attempts = searches ? limit - u.attempts : 0
  return {
    mode: u.mode,
    limit,
    attempts,
    searches,
    probes,
    probeSteps: 16,
    explore: limit > 0 && probes > 0,
    review: u.mode !== 'off' && u.reviews < 1,
  }
}
export type Allowance = ReturnType<typeof allowance>
