import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { accountsFor } from '../src/pi/accounts.js'
import { oauthInteraction } from '../src/pi/auth.js'
import { ApiStore } from '../src/pi/api.js'
import { selectModel } from '../src/pi/client.js'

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

test('API 密钥不进入公开列表或订阅凭据；更换地址不能沿用旧密钥或会话', async (t) => {
  const dir = join(tmpdir(), 'codex-' + randomUUID())
  const file = join(dir, 'api.bin')
  await mkdir(dir)
  t.after(async () => {
    await unlink(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    await rmdir(dir)
  })
  // Stand in for the OS vault, not for Pi's real registration and selection.
  let sealed = ''
  const store = new ApiStore(file, {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (value) => {
      sealed = value
      return Buffer.from('opaque')
    },
    decryptStringAsync: async () => ({ result: sealed, shouldReEncrypt: false }),
  })
  const apiKey = 'fake-test-secret'
  const input = { protocol: 'openai-completions', model: 'studio/game:7b', vision: true, apiKey }
  for (const baseUrl of ['http://example.org', 'https://u:p@example.org', 'https://example.org/?key=secret'])
    await assert.rejects(store.save({ ...input, baseUrl }))
  const saved = await store.save({ ...input, baseUrl: 'https://example.org/v1/chat/completions/' })
  assert.equal(saved.baseUrl, 'https://example.org/v1')
  assert.equal(await readFile(file, 'utf8'), 'opaque')
  assert.deepEqual(await store.list(), [saved])
  assert.equal('apiKey' in saved, false)
  const { runtime, credentials } = await offline()
  await store.register(runtime)
  assert.deepEqual(await credentials.list(), [])
  assert.equal((await runtime.getAuth(saved.provider))?.auth.apiKey, apiKey)
  assert.equal(selectModel(runtime, saved).baseUrl, saved.baseUrl)
  assert.throws(() => selectModel(runtime, { ...saved, subscriptionOnly: true }), /计费/)
  assert.throws(() => selectModel(runtime, { model: saved.model }))
  const baseUrl = 'https://other.example.org/v1'
  await assert.rejects(store.save({ ...saved, baseUrl, apiKey: '' }), /密钥/)
  const updated = await store.save({ ...saved, baseUrl, apiKey: 'replacement-key', vision: false })
  assert.notEqual(updated.provider, saved.provider)
  const fresh = await offline()
  await store.register(fresh.runtime)
  assert.throws(() => selectModel(fresh.runtime, saved, true))
  assert.throws(() => selectModel(fresh.runtime, updated))
  assert.equal(selectModel(fresh.runtime, updated, true).id, saved.model)
  await store.remove(updated.provider)
  assert.deepEqual(await store.list(), [])
})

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
