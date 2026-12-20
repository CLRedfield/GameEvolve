import { lstat, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Api, Model } from '@earendil-works/pi-ai'
import { antigravity, thinkingSchema } from '../model-controls.js'
import { writeAtomic } from '../storage/files.js'
import { plainPath, storage } from '../storage/layout.js'
import { agyPath, withAntigravity } from './antigravity-acp.js'

const level = thinkingSchema.exclude(['auto'])
const gemini = z.strictObject({
  id: z
    .string()
    .regex(/^gemini-[a-z0-9.-]{1,120}$/)
    .refine((v) => !v.includes('orchestrator')),
  name: z.string().regex(/^Gemini [^\r\n]{1,96}$/),
  levels: z.array(level).min(1).max(7),
})
const catalog = z.array(gemini).min(1).max(64)

function location() {
  const dir = storage?.agent ?? process.env.PI_CODING_AGENT_DIR
  if (!dir) throw Error('未初始化 GameEvolve 账号目录。')
  return plainPath(join(dir, 'antigravity-models.json'))
}

// This local opt-in contains only public model metadata. It is never an authorization
// to use a Gemini key, or to sign out the OS account shared with other Google tools.
async function cached() {
  try {
    const path = location()
    if ((await lstat(path)).size > 32_768) return []
    return catalog.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch {
    return []
  }
}

export async function antigravityAccount() {
  const connected = (await cached()).length > 0
  const installed = !!agyPath()
  return {
    provider: antigravity,
    subscription: connected,
    available: connected && installed,
    installed,
  } as const
}

export async function disconnectAntigravity() {
  await unlink(location()).catch((error) => {
    if (error.code !== 'ENOENT') throw Error('无法断开 GameEvolve 的 Antigravity 连接。')
  })
}

export async function connectAntigravity(parent: AbortSignal, login: (message: string) => void) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(180_000)])
  login('正在检查 Antigravity 的 Google 账号和可用模型…')
  const models = await withAntigravity({ signal, login }, async (_ctx, _id, settings) => {
    const models: z.infer<typeof gemini>[] = []
    for (const { name, value: id } of settings.choices('model')) {
      if (!gemini.shape.id.safeParse(id).success || !gemini.shape.name.safeParse(name).success) continue
      await settings.set('model', id)
      const efforts = settings.choices('thought_level')
      const levels = level.options.filter((v) => efforts.some((e) => e.value === (v === 'off' ? 'none' : v)))
      if (levels.length || !efforts.length)
        models.push({ name, id, levels: levels.length ? levels : ['off'] })
    }
    return models
  })
  if (!models.length) throw Error('此 Google 账号暂时没有可用的 Gemini 视觉模型。')
  signal.throwIfAborted()
  await writeAtomic(location(), JSON.stringify(catalog.parse(models)))
}

export async function antigravityModels(): Promise<Model<Api>[]> {
  if (!agyPath()) return []
  return (await cached()).map(({ id, name, levels }, rank) => ({
    id,
    name,
    rank,
    api: 'antigravity-acp',
    provider: antigravity,
    baseUrl: '',
    input: ['text', 'image'],
    reasoning: levels.some((v) => v !== 'off'),
    thinkingLevelMap: Object.fromEntries(level.options.map((v) => [v, levels.includes(v) ? v : null])),
    contextWindow: 1_048_576,
    maxTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }))
}
