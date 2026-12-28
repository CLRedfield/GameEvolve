import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, open, readFile, realpath, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import { authorable, identify } from '../adapters/project.js'
import { inside, plainPath, type Layout } from './layout.js'
import { checkoutDigest, digest, fingerprint, localName, objectFile, type Index } from './versions.js'
import { sha256, writeAtomic } from './files.js'

const artPath = (path: string, id: string) => path === 'ge-art-' + id + '.webp'
// Null means the file must not exist. Only the engine's content-addressed
// root WebP can be created; a model-supplied file path is never an addition.
const edit = z
  .object({ path: localName, before: fingerprint.nullable(), after: fingerprint })
  .refine((f) => f.before !== null || artPath(f.path, f.after))
export const deliverySchema = z.object({
  digest: fingerprint,
  files: z.array(edit).max(256),
  state: z.enum(['ready', 'applying', 'applied', 'restoring', 'restored']),
  blocked: z.string().optional(),
})
export type Delivery = z.infer<typeof deliverySchema>

// Cumulative, not just the last message's patch. A previously applied
// ancestor becomes the new base; unapplied ancestors are reviewed together.
export function deliveryPlan(before: Index, after: Index, parent?: Delivery): Delivery {
  if (
    parent &&
    ((parent.digest !== digest(before) && parent.digest !== checkoutDigest(before)) ||
      parent.blocked ||
      ['applying', 'restoring'].includes(parent.state))
  )
    throw Error('分支起点未验证或有未恢复的写入，请从原工程发起新任务。')
  const files = new Map<string, z.infer<typeof edit>>()
  if (parent && parent.state !== 'applied') for (const file of parent.files) files.set(file.path, { ...file })
  const plan: Delivery = { digest: checkoutDigest(after), state: 'ready', files: [] }
  if ([...before.keys()].some((path) => !after.has(path))) plan.blocked = '版本包含文件删除，请导出完整副本。'
  for (const [path, id] of after) {
    const initial = before.get(path)
    if (initial === id) continue
    if (!initial) {
      if (artPath(path, id)) files.set(path, { path, before: null, after: id })
      else plan.blocked = '含未受支持的新文件，请导出完整副本。'
      continue
    }
    const base = files.has(path) ? files.get(path)!.before : initial
    if (base === id) files.delete(path)
    else files.set(path, { path, before: base, after: id })
  }
  // Publish assets before their references, remove them last on undo.
  plan.files = [...files.values()].sort((a, b) => Number(b.before === null) - Number(a.before === null))
  if (plan.files.length > 256) {
    plan.files = []
    plan.blocked = '累计改动超过 256 个文件，请分批审阅副本。'
  }
  return deliverySchema.parse(plan)
}

async function regular(file: string) {
  const info = await lstat(plainPath(file))
  if (!info.isFile() || info.nlink !== 1 || relative(file, await realpath(file)))
    throw Error('文件不是独立普通文件：' + file)
}
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
async function verified(paths: Layout, id: string) {
  try {
    return await readVerified(paths, id)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT')
      throw Error('找不到这次改动的完整恢复点，无法安全采纳或撤销。请保留当前工程，可先在副本里试玩。')
    throw e
  }
}
async function readVerified(paths: Layout, id: string) {
  const path = objectFile(paths, id)
  await regular(path)
  if ((await lstat(path)).size > 16 * 1024 * 1024) throw Error('单个文件超出安全写回上限，请使用隔离副本。')
  const bytes = await readFile(path)
  if (hash(bytes) !== id) throw Error('恢复点内容校验失败，未覆盖原文件。')
  return bytes
}

// Keep the recovery journal and both byte images in the data directory. Open an existing
// file without truncation, then validate its actual handle before writing.
// This also preserves the original ACL and never creates a sidecar file.
async function replace(paths: Layout, file: string, expected: string, id: string) {
  const bytes = await verified(paths, id)
  await regular(file)
  const handle = await open(file, 'r+')
  try {
    const info = await handle.stat()
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size > 16 * 1024 * 1024 ||
      hash(await handle.readFile()) !== expected
    )
      throw Error('写入前文件已变化：' + file)
    async function put(data: Buffer) {
      for (let offset = 0; offset < data.length;) {
        const { bytesWritten } = await handle.write(data, offset, data.length - offset, offset)
        if (!bytesWritten) throw Error('未能写入：' + file)
        offset += bytesWritten
      }
      await handle.truncate(data.length)
      await handle.sync()
    }
    try {
      await put(bytes)
    } catch (error) {
      await put(await verified(paths, expected))
      throw error
    }
  } finally {
    await handle.close()
  }
}

type Operation = { file: string; from: string | null; to: string | null }

async function artwork(paths: Layout, id: string) {
  const bytes = await verified(paths, id)
  if (
    bytes.length < 20 ||
    bytes.length > 12 * 1024 * 1024 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.readUInt32LE(4) + 8 !== bytes.length ||
    bytes.toString('ascii', 8, 12) !== 'WEBP' ||
    !['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16))
  )
    throw Error('新增原画不是有效的 WebP。')
}

async function perform(paths: Layout, { file, from, to }: Operation) {
  if (from !== null && to !== null) return replace(paths, file, from, to)
  if (from === null && to !== null) {
    await artwork(paths, to)
    await copyFile(objectFile(paths, to), plainPath(file), constants.COPYFILE_EXCL)
    await regular(file)
    if ((await sha256(file)) !== to) throw Error('新增原画有外部改动，未覆盖：' + file)
  } else if (to === null && from !== null) {
    await regular(file)
    if ((await sha256(file)) !== from) throw Error('新增原画已被修改，未移除：' + file)
    await unlink(file)
  } else throw Error('无效写入记录')
}

export async function transfer(
  paths: Layout,
  origin: string,
  output: string,
  plan: Delivery,
  undo: boolean,
  persist: () => void,
  signal?: AbortSignal,
) {
  deliverySchema.parse(plan)
  if (
    !isAbsolute(origin) ||
    dirname(resolve(origin)) === resolve(origin) ||
    inside(paths.root, origin) ||
    !inside(paths.runs, output) ||
    relative(origin, await realpath(origin))
  )
    throw Error('请从原工程重新创建任务。')
  plainPath(origin)
  plainPath(output)
  if (plan.blocked || !plan.files.length) throw Error(plan.blocked || '没有可写回的改动')
  const recovering = plan.state === 'applying' || plan.state === 'restoring'
  if (undo !== (recovering || plan.state === 'applied')) throw Error('写入状态已改变，请刷新。')
  const { engine } = await identify(origin)
  const changes: Operation[] = []
  if (new Set(plan.files.map((e) => e.path.toLowerCase())).size !== plan.files.length)
    throw Error('写入清单包含重复路径')
  for (const entry of undo ? [...plan.files].reverse() : plan.files) {
    signal?.throwIfAborted()
    const { path, before, after } = entry
    const file = join(origin, path)
    if (before === null) {
      if (engine !== 'web' || !artPath(path, after)) throw Error('不支持的新增素材：' + path)
      await artwork(paths, after)
      const present = await lstat(plainPath(file)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e
      })
      if (!present && recovering) continue
      if (present && !undo) throw Error('已有同名文件，未覆盖：' + path)
      if (undo) {
        if (!present) throw Error('原画已被移走，未修改工程：' + path)
        await regular(file)
        if ((await sha256(file)) !== after) throw Error('检测到外部修改，未移除原画：' + path)
      }
      changes.push({ file, from: undo ? after : null, to: undo ? null : after })
      continue
    }
    if (!authorable(engine, path)) throw Error('路径不在可编辑范围：' + path)
    try {
      await regular(file)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw Error('文件已移走，未修改工程：' + path)
      throw e
    }
    const actual = await sha256(file)
    if (recovering && actual === before) continue
    if (actual !== (undo ? after : before)) throw Error('检测到外部修改，未覆盖：' + path)
    await verified(paths, before)
    await verified(paths, after)
    changes.push({ file, from: actual, to: undo ? before : after })
  }
  const prev = plan.state
  const save = async (state: Delivery['state']) => {
    const prior = plan.state
    await writeAtomic(join(output, 'delivery.json'), JSON.stringify({ origin, ...plan, state }))
    plan.state = state
    try {
      persist()
    } catch (error) {
      plan.state = prior
      throw error
    }
  }
  const done: typeof changes = []
  await save(undo ? 'restoring' : 'applying')
  try {
    for (const change of changes) {
      signal?.throwIfAborted()
      await perform(paths, change)
      done.push(change)
    }
    signal?.throwIfAborted()
    await save(undo ? 'restored' : 'applied')
  } catch (error) {
    for (const change of done.reverse())
      await perform(paths, { file: change.file, from: change.to, to: change.from })
    await save(prev)
    throw error
  }
}
