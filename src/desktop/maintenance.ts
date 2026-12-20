import { freemem } from 'node:os'
import { existsSync } from 'node:fs'
import { lstat, readdir, unlink, rmdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { inside, plainPath, type Layout } from '../storage/layout.js'
import { acquire, available } from '../storage/runtime.js'
import { pruneLibraries } from '../storage/unity-cache.js'
import { compactVersion } from '../storage/versions.js'
import type { Store } from './store.js'
import type { Job, StorageInfo } from './shared.js'
import { inspectData } from './utilities.js'

export async function usage(paths: Layout, jobs: Job[]): Promise<StorageInfo> {
  const data = await inspectData(paths.root, [], true)
  return {
    ...data,
    folders: jobs.filter((job) => inside(paths.runs, job.output)).length,
    available: await available(paths.root),
    freeMemory: freemem(),
  }
}

function protectedJob(store: Store, job: Job) {
  const book = store.data.books?.[job.threadId ?? job.id]
  return (
    !job.ended ||
    store.previews.has(job.id) ||
    !!book?.pinned ||
    !!book?.marks[job.id] ||
    job.delivery?.state === 'applying' ||
    job.delivery?.state === 'restoring'
  )
}

// These secondary captures are not referenced by the report or replay.
// Retained and rejected candidate evidence is never selected.
export async function expireEvidence(paths: Layout, store: Store, job: Job) {
  const days = store.data.prefs.evidenceDays
  if (
    !days ||
    protectedJob(store, job) ||
    !inside(paths.history, job.output) ||
    !existsSync(join(job.output, 'input.snapshot.json'))
  )
    return 0
  const cutoff = Date.now() - days * 86400000
  if (job.ended! > cutoff) return 0
  const root = plainPath(join(job.output, 'evidence'))
  if (!existsSync(root)) return 0
  let count = 0
  async function directory(path: string, depth: number) {
    for (const item of await readdir(path, { withFileTypes: true })) {
      const name = item.name
      if (item.isDirectory() && depth === 0 && /^\d{1,2}$/.test(name)) {
        await directory(join(path, name), 1)
      } else if (item.isFile() && /^(?:\d{2}\.png|[0-9a-f]{32}\.webm)$/.test(name)) {
        const file = plainPath(join(path, name))
        const stat = await lstat(file)
        if (stat.mtimeMs < cutoff && stat.nlink === 1) {
          await unlink(file)
          count++
        }
      }
    }
    if (!(await readdir(path)).length) await rmdir(path)
  }
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && /^(?:(?:(?:round|stage)-\d+-)?repeat|scout-\d+)$/.test(entry.name))
      await directory(plainPath(join(root, entry.name)), 0)
  }
  return count
}
export async function maintainProject(paths: Layout, store: Store, job: Job, signal: AbortSignal) {
  const siblings = store.data.jobs.filter((old) => old !== job && old.originalSite === job.originalSite)
  const previous = siblings.find((old) => old.checkpoint)
  const candidates = new Set([join(job.output, 'input')])
  if (job.checkpoint || basename(job.task.site) === 'input') candidates.add(job.task.site)
  if (previous && job.checkpoint) candidates.add(join(previous.output, 'play'))
  for (const path of candidates) {
    if (signal.aborted) return
    const owner = siblings.find(
      (other) => join(other.output, 'play') === path || join(other.output, 'input') === path,
    )
    if (path !== join(job.output, 'input') && (!owner || protectedJob(store, owner))) continue
    await compactVersion(paths, path)
  }
  const days = store.data.prefs.evidenceDays
  if (!days) return
  for (const old of siblings) {
    if (signal.aborted) return
    if (!old.ended || old.ended > Date.now() - days * 86400000 || old.evidenceExpired) continue
    if (protectedJob(store, old)) continue
    await expireEvidence(paths, store, store.job(old.id))
    old.evidenceExpired = true
  }
}
export async function cleanStorage(paths: Layout, store: Store, project?: string) {
  if (store.active) throw Error('运行期间无法整理存储。')
  if (project !== undefined && !store.data.jobs.some((j) => j.originalSite === project))
    throw Error('请选择已有项目。')
  const release = await acquire(paths.root)
  let versions = 0,
    media = 0,
    skipped = 0
  const latest = new Set<string>()
  try {
    for (const job of store.data.jobs) {
      if (
        !job.originalSite ||
        (project !== undefined && project !== job.originalSite) ||
        !inside(paths.history, job.output)
      )
        continue
      const recent = !latest.has(job.originalSite)
      if (job.checkpoint) latest.add(job.originalSite)
      if (protectedJob(store, job)) continue
      try {
        store.job(job.id)
        media += await expireEvidence(paths, store, job)
        for (const name of recent ? ['input'] : ['input', 'play'])
          if (await compactVersion(paths, join(job.output, name))) versions++
      } catch {
        skipped++
      }
    }
    const libraries = project === undefined ? await pruneLibraries(paths, 0) : 0
    return (
      '归档 ' +
      versions +
      ' 个副本 · 清理 ' +
      media +
      ' 个复测附件、' +
      libraries +
      ' 份 Unity 缓存' +
      (skipped ? ' · 跳过 ' + skipped + ' 个异常目录' : '')
    )
  } finally {
    await release()
  }
}
