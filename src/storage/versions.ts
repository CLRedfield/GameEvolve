import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { z } from 'zod'
import { changedPath } from '../core/changes.js'
import { creationModule } from '../adapters/project.js'
import { inside, plainPath, storage, type Layout } from './layout.js'
import { batch, sha256, writeAtomic } from './files.js'

export const fingerprint = z.string().regex(/^[0-9a-f]{64}$/)
export const localName = changedPath.refine((name) =>
  name
    .split('/')
    .every((p) => !p.startsWith('.') && !/[. ]$/.test(p) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)),
)
const schema = z.object({ format: z.literal(1), files: z.array(z.tuple([localName, fingerprint])) })
export type Index = Map<string, string>
type Kind = 'input' | 'play'
const filename = (output: string, kind: Kind) => join(output, kind + '.snapshot.json')
export function digest(files: Index) {
  const hash = createHash('sha256')
  for (const [path, id] of files) hash.update(path).update('\0').update(Buffer.from(id, 'hex'))
  return hash.digest('hex')
}
// A sealed version appends newly created artwork. The next task visits the
// directory in sorted depth-first order (js/a.js before js.zip). Compare the
// exact same paths and hashes in that order, without changing old input seals.
export function checkoutDigest(files: Index) {
  const order = [...files.keys()].map((name) => [name.replaceAll('/', '\0'), name] as const)
  order.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return digest(new Map(order.map(([, name]) => [name, files.get(name)!])))
}
export function objectFile(paths: Layout, id: string) {
  fingerprint.parse(id)
  return join(paths.objects, id.slice(0, 2), id.slice(2))
}

// No hard links. A writable working tree can never mutate an old revision.
export async function storeBlob(paths: Layout, src: string, id: string) {
  const file = plainPath(objectFile(paths, id))
  await exclusive(file, async () => {
    if (existsSync(file)) {
      if ((await lstat(file)).size !== (await lstat(src)).size) throw Error('版本对象大小异常：' + id)
      return
    }
    await mkdir(dirname(file), { recursive: true })
    const staged = join(dirname(file), '.' + randomUUID())
    try {
      await copyFile(src, staged, constants.COPYFILE_EXCL)
      if ((await sha256(staged)) !== id) throw Error('文件在建立快照时发生变化：' + src)
      await rename(staged, file)
    } finally {
      await unlink(staged).catch(() => {})
    }
  })
}

async function publish(output: string, kind: Kind, files: Index) {
  const index = schema.parse({ format: 1, files: [...files] })
  await writeAtomic(filename(output, kind), JSON.stringify(index))
}

export async function indexInput(
  root: string,
  output: string,
  names: string[],
  signal?: AbortSignal,
  paths = storage,
) {
  const entries = new Array<[string, string]>(names.length)
  await batch(
    names,
    async (name, i) => {
      const src = join(root, name)
      const hash = await sha256(src, signal)
      entries[i] = [name, hash]
      if (paths) await storeBlob(paths, src, hash)
    },
    signal,
  )
  const files = new Map(entries)
  if (paths) await publish(output, 'input', files)
  return digest(files)
}
// A first playable is a second pointer into the same content store, not
// a second mutable checkout. Only materialize it when the player opens it.
export async function pinFirstStage(
  output: string,
  after: Index,
  scenario: import('../browser/contracts.js').Scenario,
) {
  const dir = plainPath(join(output, 'first'))
  await mkdir(dir)
  await publish(dir, 'play', after)
  await writeAtomic(join(dir, 'scenario.json'), JSON.stringify(scenario))
}

export async function loadIndex(output: string, kind: Kind): Promise<Index> {
  const file = plainPath(filename(output, kind))
  const { files } = schema.parse(JSON.parse(await readFile(file, 'utf8')))
  if (
    new Set(files.map(([name]) => (process.platform === 'win32' ? name.toLowerCase() : name))).size !==
    files.length
  )
    throw Error('版本索引路径重复')
  return new Map(files)
}

// The engine only commits authorized edits and optional content-addressed artwork.
export type Version = { before: Index; after: Index }
export async function sealVersion(
  paths: Layout,
  output: string,
  edited: Index,
  inputDigest: string,
  creating = false,
): Promise<Version> {
  const before = await loadIndex(output, 'input')
  if (digest(before) !== inputDigest) throw Error('输入索引发生变化，无法归档')
  const after = new Map(before)
  const root = plainPath(join(output, 'play'))
  const art = (await readdir(root)).filter((n) => /^ge-art-[0-9a-f]{64}\.webp$/.test(n) && !before.has(n))
  for (const name of [...edited.keys(), ...art]) {
    localName.parse(name)
    if (!before.has(name) && !art.includes(name) && !(creating && creationModule(name) && edited.has(name)))
      throw Error('未授权的新增文件')
    const file = plainPath(join(root, name))
    const id = await sha256(file)
    if (edited.has(name) && edited.get(name) !== id) throw Error('验收后文件有变化，不能发布：' + name)
    if (art.includes(name) && name !== 'ge-art-' + id + '.webp') throw Error('插画校验失败')
    await storeBlob(paths, file, id)
    after.set(name, id)
  }
  await publish(output, 'play', after)
  return { before, after }
}

const busy = new Map<string, Promise<void>>()
async function exclusive(path: string, fn: () => Promise<void>) {
  const prev = busy.get(path) ?? Promise.resolve()
  const pending = prev.catch(() => {}).then(fn)
  busy.set(path, pending)
  try {
    await pending
  } finally {
    if (busy.get(path) === pending) busy.delete(path)
  }
}
export function isVersion(paths: Layout, path: string) {
  return (
    inside(paths.runs, path) &&
    ['play', 'input'].includes(basename(path)) &&
    existsSync(filename(dirname(path), basename(path) as Kind))
  )
}

export async function materializeVersion(path: string, signal?: AbortSignal, paths = storage) {
  if (!paths || !isVersion(paths, path)) return
  return restoreTree(paths, path, dirname(path), basename(path) as Kind, signal)
}

// Ad-hoc studies start from sealed objects, never from a user's possibly
// modified preview. Changes inside the disposable copy stay local to that study.
export async function withVersion<T>(
  paths: Layout,
  output: string,
  run: (site: string, fingerprint: string) => Promise<T>,
  signal?: AbortSignal,
) {
  const site = join(paths.temp, 'study-' + randomUUID())
  const files = await loadIndex(output, 'play')
  await restoreTree(paths, site, output, 'play', signal, true, files)
  try {
    return await run(site, checkoutDigest(files))
  } finally {
    await removeFiles(site, files)
  }
}

// Unity Editor imports and mutates its project. Keep these user-opened
// workspaces apart from the immutable retained version and from test caches.
export async function previewVersion(paths: Layout, output: string, id: string) {
  const target = join(paths.previews, z.string().uuid().parse(id))
  if (!isVersion(paths, join(output, 'play')))
    throw Error('此旧版本没有可用于独立试玩的快照，请先在新版本中复测。')
  await restoreTree(paths, target, output, 'play')
  return target
}

// Reconstruct exactly the sealed project, never a potentially modified play
// folder. The picker chooses a parent, not a destination to overwrite.
export async function exportVersion(
  paths: Layout,
  output: string,
  original: string,
  parent: string,
  title?: string,
  expected?: string,
) {
  if (!isVersion(paths, join(output, 'play'))) throw Error('没有已归档的工程副本，请先重新验收。')
  if (!isAbsolute(parent) || !isAbsolute(original) || inside(original, parent) || inside(paths.root, parent))
    throw Error('请在原工程和 GameEvolve 数据目录之外选择导出位置。')
  if (!(await lstat(plainPath(parent))).isDirectory()) throw Error('请选择一个已有文件夹。')
  const label = (title?.trim() || basename(original)).replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 42) || 'Game'
  const target = join(parent, label + '-GameEvolve-' + randomUUID().slice(0, 8))
  const files = await loadIndex(output, 'play')
  if (expected && checkoutDigest(files) !== expected) throw Error('封存版本已变化，不能按原验收结果导出。')
  await restoreTree(paths, target, output, 'play', undefined, true, files)
  return target
}

async function restoreTree(
  paths: Layout,
  path: string,
  output: string,
  kind: Kind,
  signal?: AbortSignal,
  fresh = false,
  index?: Index,
) {
  await exclusive(path, async () => {
    plainPath(path)
    if (existsSync(path)) {
      if (fresh) throw Error('导出目录已存在，没有覆盖它。请重新导出。')
      return
    }
    const files = index ?? (await loadIndex(output, kind))
    const staging = path + '.loading-' + randomUUID()
    await mkdir(staging)
    try {
      await batch(
        [...files],
        async ([name, id]) => {
          const target = join(staging, name)
          await mkdir(dirname(target), { recursive: true })
          await copyFile(plainPath(objectFile(paths, id)), target, constants.COPYFILE_EXCL)
          if ((await sha256(target, signal)) !== id) throw Error('快照对象校验失败：' + name)
        },
        signal,
      )
      if (fresh && existsSync(path)) throw Error('导出路径被占用，请重新选择。')
      await rename(staging, path)
    } catch (error) {
      await removeFiles(staging, files)
      throw error
    }
  })
}

async function removeFiles(root: string, files: Index) {
  const dirs = new Set([root])
  await batch([...files.keys()], async (name) => {
    const file = join(root, name)
    if (existsSync(file)) await unlink(plainPath(file))
    for (let p = dirname(file); p !== root; p = dirname(p)) dirs.add(p)
  })
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) if (existsSync(dir)) await rmdir(dir)
}

// Never collect a modified tree, even if a user added just one untracked file.
export async function compactVersion(paths: Layout, path: string) {
  if (!isVersion(paths, path)) return false
  let removed = false
  await exclusive(path, async () => {
    if (!existsSync(path) || relative(path, await realpath(path))) return
    const files = await loadIndex(dirname(path), basename(path) as Kind)
    const expectedDirs = new Set<string>()
    for (const name of files.keys()) {
      for (let dir = dirname(join(path, name)); dir !== path; dir = dirname(dir)) expectedDirs.add(dir)
    }
    const actual = await readdir(path, { recursive: true, withFileTypes: true })
    const names = new Set<string>()
    for (const entry of actual) {
      const name = relative(path, join(entry.parentPath, entry.name)).replaceAll('\\', '/')
      if (entry.isDirectory() && expectedDirs.has(join(path, name))) continue
      if (!entry.isFile() || !files.has(name)) return
      names.add(name)
    }
    if (names.size !== files.size) return
    // Move the candidate out of circulation before hashing. If verification
    // fails, return the entire directory intact, never delete a changed file.
    const stage = path + '.archiving-' + randomUUID()
    await rename(path, stage)
    try {
      const seen = new Set<string>()
      await batch([...files], async ([name, id]) => {
        const file = plainPath(join(stage, name))
        const blob = plainPath(objectFile(paths, id))
        if ((await sha256(file)) !== id || (!seen.has(id) && (await sha256(blob)) !== id))
          throw Error('版本有外部改动或对象损坏，跳过归档：' + name)
        seen.add(id)
      })
    } catch (error) {
      await rename(stage, path)
      throw error
    }
    await removeFiles(stage, files)
    removed = true
  })
  return removed
}
