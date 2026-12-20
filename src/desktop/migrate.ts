import { constants, existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, rename, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, isAbsolute } from 'node:path'
import { experimentName, experiments } from '../engine.js'
import { batch, sha256, writeAtomic } from '../storage/files.js'
import { inside, plainPath, type Layout } from '../storage/layout.js'
import type { Snapshot } from './shared.js'

// The destination is staged. No link following, no overlay of two different
// versions, no unlink on the old volume. Interrupted copies resume by hash.
async function importTree(source: string, dest: string) {
  if (!existsSync(source)) return false
  if (relative(source, await realpath(source)) || !(await lstat(source)).isDirectory())
    throw Error('旧目录不是普通目录：' + source)
  const stage = existsSync(dest) ? dest : dest + '.importing'
  plainPath(stage)
  const names: string[] = []
  async function walk(dir: string) {
    await mkdir(plainPath(join(stage, dir)), { recursive: true })
    for (const item of await readdir(join(source, dir), { withFileTypes: true })) {
      const name = join(dir, item.name)
      if (item.isDirectory()) await walk(name)
      else if (item.isFile()) names.push(name)
      else throw Error('旧目录中存在链接：' + join(source, name))
    }
  }
  await walk('')
  await batch(names, async (name) => {
    const src = plainPath(join(source, name)),
      target = plainPath(join(stage, name))
    if (!existsSync(target)) {
      if (stage === dest) throw Error('目标已存在，不合并：' + dest)
      await copyFile(src, target, constants.COPYFILE_EXCL)
    }
    if ((await sha256(src)) !== (await sha256(target))) throw Error('迁移校验不一致：' + target)
  })
  if (stage !== dest) await rename(stage, dest)
  return true
}

export async function migrate(paths: Layout, legacy: string, decode: (raw: unknown) => Snapshot) {
  const target = join(paths.desktop, 'studio.json')
  const source = join(legacy, 'studio.json')
  if (existsSync(target)) return
  await importSkills(paths)
  if (!existsSync(source) || relative(source, await realpath(source))) return
  const data = decode(JSON.parse(await readFile(source, 'utf8')))
  const mapping = new Map<string, string>()
  for (const job of data.jobs) {
    const expected = job.outputBase ? join(job.outputBase, '.gameevolve') : experiments(job.task.site)
    if (
      !isAbsolute(job.output) ||
      dirname(job.output) !== expected ||
      !experimentName.test(basename(job.output))
    )
      throw Error('旧任务目录不可信，未迁移')
    const next = join(paths.history, basename(job.output))
    if (await importTree(job.output, next)) mapping.set(job.output, next)
  }
  function remap(path: string) {
    for (const [old, next] of mapping) if (inside(old, path)) return join(next, relative(old, path))
    return path
  }
  for (const job of data.jobs) {
    if (mapping.has(job.output)) {
      job.output = mapping.get(job.output)!
      job.outputBase = paths.runs
      job.task.site = remap(job.task.site)
      if (job.task.config) job.task.config = remap(job.task.config)
    }
  }
  data.sites = data.sites.map(remap)
  delete data.outputBase
  data.prefs.writeMode = 'isolate'
  const local = join(paths.desktop, 'Local Storage')
  if (!existsSync(local)) await importTree(join(legacy, 'Local Storage'), local)
  await writeAtomic(target, JSON.stringify(data))
}
async function importSkills(paths: Layout) {
  const skills = join(homedir(), '.gameevolve', 'skills')
  if (existsSync(skills) && !relative(skills, await realpath(skills))) {
    for (const dir of await readdir(skills, { withFileTypes: true }))
      if (dir.isDirectory() && /^[a-z0-9_-]{1,64}$/i.test(dir.name)) {
        const to = join(paths.skills, dir.name)
        if (!existsSync(to)) await importTree(join(skills, dir.name), to)
      }
  }
}
