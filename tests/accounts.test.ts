import assert from 'node:assert/strict'
import test from 'node:test'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { accountsFor } from '../src/pi/accounts.js'
import { oauthInteraction } from '../src/pi/auth.js'

async function offline() {
  const credentials = new InMemoryCredentialStore()
  const runtime = await ModelRuntime.create({
    credentials,
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  })
  return { credentials, runtime }
}

test('Pi logout removes only the explicitly selected stored subscription', async () => {
  const { credentials, runtime } = await offline()
  const oauth = { type: 'oauth' as const, refresh: 'fake', access: 'fake', expires: 0 }
  for (const provider of ['openai-codex', 'openai', 'other']) {
    await credentials.modify(provider, async () => oauth)
  }
  const accounts = accountsFor(runtime)
  assert.deepEqual(await accounts.getAccounts(), [
    { provider: 'openai-codex', available: true, subscription: true },
    { provider: 'openai', available: true, subscription: true },
  ])
  await assert.rejects(accounts.logout('other' as 'openai'), /不支持/)
  await accounts.logout('openai-codex')
  await assert.rejects(accounts.logout('openai-codex'), /没有可退出/)
  // The external Pi client has since replaced the other subscription with a stored API credential.
  await credentials.modify('openai', async () => ({ type: 'api_key', key: 'fake' }))
  await assert.rejects(accounts.logout('openai'), /没有可退出/)
  assert.deepEqual(await credentials.list(), [
    { providerId: 'openai', type: 'api_key' },
    { providerId: 'other', type: 'oauth' },
  ])
})

test('environment-only status emits no credential fields and cannot enable logout', async () => {
  const { runtime } = await offline()
  const accounts = accountsFor({
    getProvider: (provider) => runtime.getProvider(provider),
    listCredentials: async () => [],
    checkAuth: async () => ({ type: 'api_key', source: 'private metadata' }),
    logout: async () => assert.fail('unexpected deletion'),
    settleCredentialWrites: async () => {},
  })
  assert.deepEqual(await accounts.getAccounts(), [
    { provider: 'openai-codex', available: false, subscription: false },
    { provider: 'openai', available: true, subscription: false },
  ])
  await assert.rejects(accounts.logout('openai'), /没有可退出/)
})

test('manual prompt obeys global login cancellation and independent callback completion', async () => {
  for (const cancelLogin of [false, true]) {
    const login = new AbortController(),
      callback = new AbortController()
    const interaction = oauthInteraction({
      signal: login.signal,
      notify: () => assert.fail('stale browser request'),
      prompt: async (_, signal) =>
        new Promise<string>((_, reject) => {
          signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })
        }),
    })
    const input = interaction.prompt({ type: 'manual_code', message: 'test', signal: callback.signal })
    if (cancelLogin) login.abort()
    else callback.abort()
    await assert.rejects(input, { name: 'AbortError' })
    assert.equal(login.signal.aborted, cancelLogin)
    login.abort()
    interaction.notify({ type: 'auth_url', url: 'https://example.invalid' })
    await assert.rejects(interaction.prompt({ type: 'manual_code', message: 'test' }), { name: 'AbortError' })
  }
})
