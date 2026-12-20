import { z } from 'zod'
import { playModeSchema } from './agent/play-policy.js'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'

export const antigravity = 'antigravity'
export const loginProviders = ['openai-codex', 'openai', antigravity] as const
export type LoginProvider = (typeof loginProviders)[number]

export const apiProtocols = {
  'openai-completions': ['OpenAI 兼容 · Chat Completions', 'https://api.openai.com/v1'],
  'openai-responses': ['OpenAI · Responses', 'https://api.openai.com/v1'],
  'anthropic-messages': ['Anthropic · Messages', 'https://api.anthropic.com'],
  'google-generative-ai': ['Google · Gemini', 'https://generativelanguage.googleapis.com/v1beta'],
} as const
export type ApiConnection = {
  provider: string
  protocol: keyof typeof apiProtocols
  baseUrl: string
  model: string
  vision: boolean
}
export type ApiInput = Omit<ApiConnection, 'provider'> & { provider?: string; apiKey: string }
export const isApiConnection = (provider: string) => /^api-[a-f0-9]{12}$/.test(provider)

export const thinkingSchema = z.enum(['auto', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
export type Thinking = z.infer<typeof thinkingSchema>
export const thinkingLabels: Record<Thinking, string> = {
  auto: '自动',
  off: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最高',
}
export function automaticThinking(levels: ModelThinkingLevel[]): ModelThinkingLevel {
  return levels.includes('medium') ? 'medium' : (levels.find((l) => l !== 'off') ?? 'off')
}

export const imageModeSchema = z.enum(['auto', 'always', 'off'])
export const visualReviewSchema = z.enum(['preview', 'blind'])
// An empty selection deliberately means subscription-only auto routing. It
// must not be confused with an omitted override, which inherits the parent.
export const modelControlsSchema = z.strictObject({
  selectedModel: z.string().regex(/^(?:[^:\s]{1,120}:.{1,180})?$/),
  thinking: thinkingSchema,
  subscriptionOnly: z.boolean().optional(),
  imageMode: imageModeSchema.optional(),
  visualReview: visualReviewSchema.optional(),
  playMode: playModeSchema.optional(),
})
export type ModelControls = z.infer<typeof modelControlsSchema>
export function selectedFields(selected: string) {
  const colon = selected.indexOf(':')
  return colon < 1
    ? { provider: undefined, model: undefined }
    : { provider: selected.slice(0, colon), model: selected.slice(colon + 1) }
}
export function modelKey(task: { provider?: string; model?: string }) {
  return task.provider && task.model ? task.provider + ':' + task.model : ''
}
