import { randomBytes } from 'node:crypto'
import { lstat, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { apiProtocols, isApiConnection, type ApiConnection } from '../model-controls.js'
import { plainPath, storage } from '../storage/layout.js'
import { writeAtomic } from '../storage/files.js'

const input = z.strictObject({
  provider: z.string().refine(isApiConnection).optional(),
  protocol: z.enum(Object.keys(apiProtocols) as (keyof typeof apiProtocols)[]),
  baseUrl: z.string().trim().min(1).max(1024),
  model: z
    .string()
    .trim()
    .regex(/^[\w.-][\w.:/@+-]{0,179}$/),
  vision: z.boolean(),
  apiKey: z
    .string()
    .trim()
    .max(4096)
    .regex(/^[!-~]*$/),
})
const record = input.required().extend({ apiKey: input.shape.apiKey.min(1) })
type RecordWithKey = z.infer<typeof record>
type Encryption = Pick<
  Electron.SafeStorage,
  'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'
>

function endpoint({ baseUrl, protocol }: Pick<ApiConnection, 'baseUrl' | 'protocol'>) {
  const url = URL.parse(baseUrl)
  if (!url || !/^https?:\/\//i.test(baseUrl) || /[\s\\?#]/.test(baseUrl) || url.username || url.password)
    throw Error('请输入完整的 API 地址，不要带账号、密码或查询参数。')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw Error('API 地址需要使用 HTTPS。只有本机服务可以使用 HTTP。')
  const suffix = {
    'openai-completions': '/chat/completions',
    'openai-responses': '/responses',
    'anthropic-messages': '/v1/messages',
    'google-generative-ai': '/models',
  }[protocol]
  let path = url.pathname.replace(/\/+$/, '')
  if (path.endsWith(suffix)) path = path.slice(0, -suffix.length)
  else if (/\/(?:chat\/completions|responses|messages)$/.test(path))
    throw Error('地址与接口类型不一致。请检查接口类型，或只填写 Base URL。')
  if (protocol === 'anthropic-messages') path = path.replace(/\/v1$/, '')
  if (!path && protocol.startsWith('openai-') && url.hostname === 'api.openai.com') path = '/v1'
  if (!path && protocol === 'google-generative-ai') path = '/v1beta'
  return url.origin + path
}

function publicConnection({ provider, protocol, baseUrl, model, vision }: RecordWithKey): ApiConnection {
  return { provider, protocol, baseUrl, model, vision }
}

// Seal the destination and the key together. Neither belongs in preferences,
// login credentials, exported settings, or the renderer's model catalog.
export class ApiStore {
  constructor(
    private file: string,
    private encryption: Encryption,
  ) {}

  private async read(): Promise<RecordWithKey[]> {
    try {
      const info = await lstat(plainPath(this.file)).catch((e) => {
        if (e.code !== 'ENOENT') throw e
        return null
      })
      if (!info) return []
      if (!info.isFile() || info.size > 512 * 1024) throw Error()
      const { result } = await this.encryption.decryptStringAsync(await readFile(this.file))
      return z.array(record).max(32).parse(JSON.parse(result))
    } catch {
      throw Error('无法读取本机 API 连接，请使用保存密钥时的系统账号。')
    }
  }

  private async write(entries: RecordWithKey[]) {
    try {
      const path = plainPath(this.file)
      if (!entries.length) return await unlink(path)
      if (!(await this.encryption.isAsyncEncryptionAvailable())) throw Error()
      await writeAtomic(path, await this.encryption.encryptStringAsync(JSON.stringify(entries)))
    } catch {
      throw Error('无法更新 API 连接，请检查系统加密服务和数据目录权限。')
    }
  }

  async list() {
    return (await this.read()).map(publicConnection)
  }

  async save(value: unknown) {
    const result = input.safeParse(value)
    if (!result.success) throw Error('请检查 API 地址、模型 ID 和密钥。密钥不需要加 Bearer。')
    const data = result.data
    const entries = await this.read()
    const previous = entries.find((c) => c.provider === data.provider)
    if (data.provider && !previous) throw Error('连接已移除，请重新添加。')
    if (!previous && entries.length >= 32) throw Error('最多保存 32 个 API 连接。')
    const next = { ...data, provider: data.provider ?? '', baseUrl: endpoint(data) }
    if (next.baseUrl.length > 1024 || /(?:^|\/)(?:sk-|AIza|ghp_|github_pat_)/i.test(next.baseUrl))
      throw Error('请检查 API 地址是否过长或含有密钥。')
    const sameEndpoint = previous?.baseUrl === next.baseUrl && previous.protocol === next.protocol
    if (sameEndpoint) next.apiKey ||= previous.apiKey
    if (!next.apiKey) throw Error('添加连接或更换接口地址、类型时，请填写 API 密钥。')
    // Never redirect existing chats or image requests to a new service or model.
    if (!sameEndpoint || previous.model !== next.model || previous.vision !== next.vision)
      next.provider = 'api-' + randomBytes(6).toString('hex')
    if (
      /^(?:sk-|AIza|ghp_|github_pat_)/i.test(next.model) ||
      (next.apiKey.length >= 8 && (next.model.includes(next.apiKey) || next.baseUrl.includes(next.apiKey)))
    )
      throw Error('密钥只能填在 API Key 一栏。')
    const others = entries.filter((c) => c !== previous)
    if (
      others.some((c) => c.protocol === next.protocol && c.baseUrl === next.baseUrl && c.model === next.model)
    )
      throw Error('这个模型已经添加，请编辑已有连接。')
    if (previous) entries[entries.indexOf(previous)] = next
    else entries.push(next)
    await this.write(entries)
    return publicConnection(next)
  }

  async remove(provider: string) {
    const entries = await this.read()
    const remaining = entries.filter((c) => c.provider !== provider)
    if (entries.length === remaining.length) throw Error('未找到这个 API 连接。')
    await this.write(remaining)
  }

  async register(runtime: ModelRuntime, signal?: AbortSignal) {
    // A locked vault must not disable existing subscriptions. list() reports the
    // problem in Settings; an explicitly selected missing API still fails closed.
    const entries = await this.read().catch(() => [])
    for (const { provider, protocol, baseUrl, model, vision, apiKey } of entries) {
      signal?.throwIfAborted()
      const source =
        protocol === 'anthropic-messages'
          ? 'anthropic'
          : protocol === 'google-generative-ai'
            ? 'google'
            : 'openai'
      const known = runtime.getModel(source, model)
      const url = new URL(baseUrl)
      runtime.registerProvider(provider, {
        api: protocol,
        baseUrl,
        models: [
          {
            id: model,
            name: model + ' · ' + url.host + (protocol === 'openai-responses' ? ' · Responses' : ''),
            input: vision ? ['text', 'image'] : ['text'],
            reasoning: known?.reasoning ?? false,
            thinkingLevelMap: known?.thinkingLevelMap,
            contextWindow: known?.contextWindow ?? 128000,
            maxTokens: known?.maxTokens ?? 8192,
            cost: known?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            compat:
              protocol === 'openai-completions' && url.hostname !== 'api.openai.com'
                ? {
                    supportsStore: false,
                    supportsStrictMode: false,
                    supportsUsageInStreaming: false,
                    maxTokensField: 'max_tokens',
                  }
                : known?.api === protocol
                  ? known.compat
                  : undefined,
          },
        ],
      })
      // A provider configuration key can be interpreted as a command or an env
      // reference by Pi. Only pass literal keys through its in-memory overlay.
      await runtime.setRuntimeApiKey(provider, apiKey, { signal })
    }
  }
}

export async function desktopApis() {
  if (!storage || !process.versions.electron) throw Error('请在桌面应用中管理 API 连接。')
  return new ApiStore(join(storage.agent, 'api-connections.bin'), (await import('electron')).safeStorage)
}

export const apiFetch: typeof fetch = (url, init) => fetch(url, { ...init, redirect: 'error' })
