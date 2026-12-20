import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { createRuntime } from './auth.js'
import { antigravity, type LoginProvider } from '../model-controls.js'

const providers = ['openai-codex', 'openai'] as const
type Provider = (typeof providers)[number]
type Account = { provider: Provider; subscription: boolean; available: boolean }
type Runtime = Pick<
  ModelRuntime,
  'getProvider' | 'checkAuth' | 'listCredentials' | 'logout' | 'settleCredentialWrites'
>

class NotSubscription extends Error {}

/** Local metadata, not a network entitlement check. Never resolve a stored key or refresh an OAuth token. */
export function accountsFor(runtime: Runtime) {
  return {
    async getAccounts(): Promise<Account[]> {
      const entries = await runtime.listCredentials()
      return Promise.all(
        providers.map(async (provider) => {
          const auth = runtime.getProvider(provider)?.auth
          const stored = entries.find((entry) => entry.providerId === provider)
          const subscription = stored?.type === 'oauth' && auth?.oauth?.isSubscription === true
          // Check ambient auth only when no stored credential owns this provider.
          const api = !!auth?.apiKey && (stored ?? (await runtime.checkAuth(provider)))?.type === 'api_key'
          return { provider, subscription, available: subscription || api }
        }),
      )
    },

    async logout(provider: Provider): Promise<void> {
      if (!providers.includes(provider)) throw new Error('不支持此登录方式')
      // Re-read at confirmation time, never trust a cached renderer status.
      const entries = await runtime.listCredentials()
      if (
        runtime.getProvider(provider)?.auth.oauth?.isSubscription !== true ||
        !entries.some((entry) => entry.providerId === provider && entry.type === 'oauth')
      ) {
        throw new NotSubscription('当前没有可退出的 ChatGPT 订阅登录')
      }
      try {
        await runtime.logout(provider)
      } finally {
        await runtime.settleCredentialWrites()
      }
    },
  }
}

export async function getAccounts() {
  try {
    const accounts = await accountsFor(await createRuntime(undefined, false)).getAccounts()
    return [...accounts, await (await import('./antigravity.js')).antigravityAccount()]
  } catch {
    // Do not forward storage errors (which may contain excerpts of invalid JSON) over IPC.
    throw new Error('无法读取本机 Pi 授权状态')
  }
}

export async function logout(provider: LoginProvider): Promise<void> {
  if (provider === antigravity) return (await import('./antigravity.js')).disconnectAntigravity()
  if (!providers.includes(provider)) throw new Error('不支持此登录方式')
  try {
    await accountsFor(await createRuntime(undefined, false)).logout(provider)
  } catch (error) {
    if (error instanceof NotSubscription) throw error
    throw new Error('无法确认 Pi 退出结果，请刷新账号状态')
  }
}
