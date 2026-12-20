import type { AuthInteraction } from '@earendil-works/pi-ai'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { antigravity, type LoginProvider } from '../model-controls.js'

export async function createRuntime(signal?: AbortSignal, refreshOnCreate = true): Promise<ModelRuntime> {
  // Only Pi's built-in model registry and credentials. No workspace/provider scripts.
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent')
  return ModelRuntime.create({ modelsPath: null, allowModelNetwork: false, signal, refreshOnCreate })
}

interface Hooks {
  signal: AbortSignal
  notify: (message: string, url?: string) => void
  prompt: (label: string, signal?: AbortSignal) => Promise<string>
}

/** The Codex manual prompt can outlive the browser callback, e.g. when the loopback port is busy. */
export function oauthInteraction(hooks: Hooks): AuthInteraction {
  const { signal } = hooks
  return {
    signal,
    async prompt(request) {
      const active = request.signal ? AbortSignal.any([signal, request.signal]) : signal
      active.throwIfAborted()
      if (request.type === 'select' && request.options.some((o) => o.id === 'browser')) return 'browser'
      if (request.type !== 'manual_code') throw new Error('仅支持浏览器授权')
      const label = '仅当浏览器未自动返回时粘贴授权回调地址或授权码，勿输入 API 密钥。'
      const response = (await hooks.prompt(label, active)).trim()
      active.throwIfAborted()
      if (/^(sk-|bearer\s)/i.test(response)) throw new Error('这里只接受浏览器授权回调，不接受 API 密钥。')
      return response
    },
    notify(event) {
      if (signal.aborted) return
      if (event.type === 'auth_url') hooks.notify('请在浏览器中完成 ChatGPT 登录。', event.url)
      else if (event.type === 'device_code')
        hooks.notify('设备验证码：' + event.userCode, event.verificationUri)
      else hooks.notify(event.message)
    },
  }
}

/** Pi owns the PKCE exchange, local callback listener, persistence and renewal. */
export async function login(provider: LoginProvider, hooks: Hooks): Promise<void> {
  if (provider === antigravity)
    return (await import('./antigravity.js')).connectAntigravity(hooks.signal, hooks.notify)
  if (provider !== 'openai' && provider !== 'openai-codex') throw new Error('不支持此登录方式')
  hooks.signal.throwIfAborted()
  const runtime = await createRuntime(hooks.signal, false)
  const { SettingsManager, getAgentDir } = await import('@earendil-works/pi-coding-agent')
  hooks.signal.throwIfAborted()
  const settings = SettingsManager.create(getAgentDir(), undefined, { projectTrusted: false })
  try {
    await runtime.login(provider, 'oauth', oauthInteraction(hooks), {
      agentName: 'GameEvolve',
      getDeviceId: () => settings.getOrCreateDeviceId(),
    })
  } finally {
    await Promise.all([settings.flush(), runtime.settleCredentialWrites()])
  }
}
