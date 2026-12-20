import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, rmdir, lstat, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { storage, plainPath, type Layout } from './layout.js'
import { sha256, writeAtomic } from './files.js'
import { session } from './runtime.js'

const marker = 'gameevolve-library-v1'
const record = 'cache.json'
export async function pruneLibraries(paths: Layout, keep: number, exclude?: string) {
  const caches: { dir: string; used: number }[] = []
  for (const entry of await readdir(paths.unity, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[0-9a-f]{24}$/.test(entry.name)) continue
    const dir = join(paths.unity, entry.name)
    if (dir === exclude || relative(dir, await realpath(dir))) continue
    try {
      const info = JSON.parse(await readFile(plainPath(join(dir, record)), 'utf8'))
      if (
        info.format === marker &&
        info.key === entry.name &&
        Number.isFinite(info.used) &&
        (await readdir(dir)).every((n) => n === record || n === 'Library')
      )
        caches.push({ dir, used: info.used })
    } catch {
      continue
    }
  }
  let count = 0
  for (const { dir } of caches.sort((a, b) => b.used - a.used).slice(keep)) {
    const library = plainPath(join(dir, 'Library'))
    if (existsSync(library) && !(await lstat(library)).isDirectory()) continue
    if (existsSync(library)) await rm(library, { recursive: true, maxRetries: 2 })
    await rm(join(dir, record))
    await rmdir(dir)
    count++
  }
  return count
}

// Under the global worker lease. Only Library survives. Rebuild source,
// project settings, and the probe every time at the same physical path.
export async function unityLease(source: string, version: string, log: (text: string) => void) {
  const context = session.getStore()
  if (!storage || !context || !context.policy.cacheSlots) return
  const hash = createHash('sha256')
    .update(marker)
    .update('\0')
    .update(context.origin)
    .update('\0')
    .update(version)
  for (const name of [
    'Packages/manifest.json',
    'Packages/packages-lock.json',
    'ProjectSettings/ProjectVersion.txt',
  ]) {
    const path = join(source, name)
    hash.update(name).update(existsSync(path) ? await sha256(path) : 'missing')
  }
  const key = hash.digest('hex').slice(0, 24)
  const dir = plainPath(join(storage.unity, key))
  const library = join(dir, 'Library')
  const working = join(dir, 's')
  const runner = join(working, 'Run')
  const current = join(runner, 'Library')
  if (existsSync(dir)) {
    const meta = JSON.parse(await readFile(plainPath(join(dir, record)), 'utf8'))
    if (meta.format !== marker || meta.key !== key) throw Error('Unity 缓存目录标记无效')
    if (existsSync(working)) {
      log('旧任务未正常退出，使用独立临时工程。')
      return
    }
  } else {
    await mkdir(dir)
    await writeAtomic(join(dir, record), JSON.stringify({ format: marker, key, used: Date.now() }))
  }
  await pruneLibraries(storage, context.policy.cacheSlots - 1, dir)
  await mkdir(working)
  return {
    working,
    runner,
    async attach() {
      if (!existsSync(library)) return
      await rename(plainPath(library), plainPath(current))
      log('Unity · 复用同工程、同版本和相同包依赖的 Library')
    },
    async close(success: boolean) {
      plainPath(working)
      if (success && existsSync(current) && (await lstat(plainPath(current))).isDirectory()) {
        await rename(current, library)
        await writeAtomic(join(dir, record), JSON.stringify({ format: marker, key, used: Date.now() }))
      }
      await rm(working, { recursive: true, maxRetries: 4, retryDelay: 500 })
    },
  }
}
