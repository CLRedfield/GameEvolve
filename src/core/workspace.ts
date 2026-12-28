import { mountTrial } from '../browser/site.js'
import { batch, writeAtomic } from '../storage/files.js'
import { indexInput, materializeVersion } from '../storage/versions.js'
import { storage, requireOutput, inside as contains } from '../storage/layout.js'
export { writeAtomic } from '../storage/files.js'
import {
  identify,
  authorable,
  automatic,
  creationModule,
  privateText,
  type ProjectInfo,
} from '../adapters/project.js'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { VisualScope } from '../skill-options.js'
import type { Edit, Project } from './contracts.js'
import { patch, type Sources } from './edits.js'

const omit = new Set([
  'node_modules',
  'coverage',
  'tests',
  '__tests__',
  '__pycache__',
  'venv',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'agents.md',
])

function entryHtml(entry: string) {
  const path = decodeURIComponent(entry.split(/[?#]/)[0].replace(/^\//, ''))
  const file = !path || path.endsWith('/') ? path + 'index.html' : path
  if (
    !/\.html$/i.test(file) ||
    /[:\\\x00-\x1f]/.test(file) ||
    file.split('/').some((s) => !s || s === '.' || s === '..')
  )
    return null
  return file
}

/** The only optional extension to a retained allowlist is the exact displayed entry. */
export function optionalEntry(project: Project) {
  const name = entryHtml(project.scenarios[0].path)
  return name && project.editable.length < 64 && !project.editable.includes(name) ? name : null
}
const privateFile = /\.(env|map|pem|pfx|key|p12|log|bak)$/i

// A neutral, offline entry point, not a demo or a genre template. These
// bytes become the immutable input snapshot, never files in a user's folder.
const webSeed: Sources = {
  'index.html': [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>Game</title><link rel="stylesheet" href="style.css"></head>',
    '<body><main id="game"></main><script src="content.js"></script><script src="game.js"></script></body></html>',
  ].join('\n'),
  'style.css': 'body { margin: 0; background: #14171c; color: white }\n',
  'content.js': '// Game content\n',
  'game.js': '// Game entry\n',
}

async function paths(root: string, signal?: AbortSignal, unity = false): Promise<string[]> {
  const files: string[] = []
  if (!(await lstat(root)).isDirectory()) throw new Error('站点不是普通目录：' + root)
  async function visit(prefix: string) {
    const names: string[] = []
    for (const name of (await readdir(join(root, prefix))).sort()) {
      signal?.throwIfAborted()
      if (unity && !prefix && !['Assets', 'Packages', 'ProjectSettings'].includes(name)) continue
      if (name.startsWith('.') || (!unity && omit.has(name.toLowerCase())) || privateFile.test(name)) continue
      if (/[\\:\r\n\t]|[. ]$/.test(name)) throw new Error('不支持的文件名：' + name)
      const path = prefix + name
      names.push(path)
    }
    const infos: Awaited<ReturnType<typeof lstat>>[] = []
    await batch(
      names,
      async (path, i) => {
        infos[i] = await lstat(join(root, path))
      },
      signal,
    )
    for (const [i, path] of names.entries()) {
      const info = infos[i]
      if (info.isDirectory() && !info.isSymbolicLink()) await visit(path + '/')
      else if (info.isFile() && info.nlink === 1) files.push(path)
      else throw new Error('拒绝链接或特殊文件：' + path)
    }
  }
  await visit('')
  return files
}

// Resolve the nearest existing ancestor BEFORE creating a directory through a possible alias.
async function checkOutput(site: string, output: string) {
  let dir = resolve(output)
  while (true) {
    try {
      const physical = await realpath(dir)
      if (contains(site, physical)) throw new Error('输出目录不能在源站点内')
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dir === dirname(dir)) throw error
      dir = dirname(dir)
    }
  }
}

export async function copyReference(config: string, reference: string, output: string) {
  const base = dirname(await realpath(config))
  const parts = reference.split('/')
  if (parts.some((p) => !p || /[:\\]|[. ]$/.test(p)) || !/\.(png|jpe?g|webp)$/i.test(reference)) {
    throw new Error('参考图必须是配置目录内的 PNG、JPEG 或 WebP 文件')
  }
  let path = base
  for (const part of parts) {
    path = join(path, part)
    if ((await lstat(path)).isSymbolicLink()) throw new Error('拒绝参考图路径中的链接')
  }
  const info = await lstat(path)
  if (!info.isFile() || info.nlink !== 1 || !contains(base, await realpath(path))) {
    throw new Error('参考图必须是配置目录内的常规文件')
  }
  const name = 'reference' + extname(path).toLowerCase()
  await copyFile(path, join(output, name), constants.COPYFILE_EXCL)
  return name
}

async function cloneTree(
  root: string,
  target: string,
  files: string[],
  changes: Sources,
  signal?: AbortSignal,
) {
  const dirs = new Map<string, Promise<unknown>>()
  await batch(
    files,
    async (path) => {
      const dest = join(target, path)
      const dir = dirname(dest)
      if (!dirs.has(dir)) dirs.set(dir, mkdir(dir, { recursive: true }))
      await dirs.get(dir)
      if (Object.hasOwn(changes, path)) await writeFile(dest, changes[path]!, { flag: 'wx' })
      else await copyFile(join(root, path), dest, constants.COPYFILE_EXCL)
    },
    signal,
  )
}

/** Remove only files from this trial, never recursively delete unexpected entries. */
async function cleanTrial(candidate: string, files: string[], unity: boolean) {
  if ((await realpath(candidate)) !== candidate) throw new Error('临时目录路径变更：' + candidate)
  const expected = new Set(files)
  const staged = await paths(candidate, undefined, unity)
  if (staged.some((p) => !expected.has(p))) throw new Error('临时目录出现未知文件：' + candidate)
  await batch(staged, (p) => unlink(join(candidate, p)))
  const dirs = new Set([candidate])
  for (const file of files) {
    for (let dir = dirname(join(candidate, file)); dir !== candidate; dir = dirname(dir)) dirs.add(dir)
  }
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    try {
      await rmdir(dir)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  }
}

export const agentFileLimit = 2_000_000

export async function sourceFiles(site: string): Promise<string[]> {
  const { engine } = await identify(site)
  return (await paths(resolve(site), undefined, engine === 'unity'))
    .filter((p) => authorable(engine, p))
    .sort()
}

export class Workspace {
  // Reopening a saved plan reads a real directory instead of the in-memory
  // seed. Check every byte and the inventory, never just an empty-looking DOM.
  isBlankWeb(files: Sources) {
    return (
      this.info.engine === 'web' &&
      this.originals.length === Object.keys(webSeed).length &&
      isDeepStrictEqual(files, webSeed)
    )
  }

  readonly root: string
  readonly editable: string[]
  private readonly index: Set<string>
  private readonly pending = new Set<string>()
  private readonly published = new Set<string>()
  private readonly originals: string[]
  digest = ''
  private artwork?: { name: string; data: Buffer }

  private constructor(
    readonly source: string,
    readonly output: string,
    readonly info: ProjectInfo,
    readonly catalog: string[],
    readonly autonomous: boolean,
    files: string[],
    edits: string[],
    readonly visualScope: VisualScope,
    private readonly signal?: AbortSignal,
    private readonly seed: Sources = {},
  ) {
    this.root = join(output, 'play')
    for (const path of files) this.published.add(path)
    this.originals = files
    this.editable = [...edits]
    this.index = new Set(catalog)
  }

  static async create(
    site: string,
    out: string,
    edits?: string[],
    entry = 'index.html',
    signal?: AbortSignal,
    visualScope: VisualScope = 'small',
    access: 'automatic' | 'inherited' | 'fixed' = 'fixed',
    create = false,
  ) {
    requireOutput(out)
    if (!site && !create) throw Error('请先选择项目。')
    if (site) await materializeVersion(site, signal)
    if (create && (!site || ((await lstat(site)).isDirectory() && !(await readdir(site)).length))) {
      if (edits || entry !== 'index.html') throw Error('从空白开始时请使用默认入口和自动文件范围。')
      const output = resolve(out)
      if (site) await checkOutput(await realpath(site), output)
      signal?.throwIfAborted()
      await mkdir(dirname(output), { recursive: true })
      await mkdir(output)
      const files = Object.keys(webSeed).sort()
      return new Workspace(
        join(output, 'input'),
        output,
        { engine: 'web', entry, scenes: [] },
        files,
        true,
        files,
        files,
        visualScope,
        signal,
        webSeed,
      )
    }
    if (storage && contains(await realpath(site).catch(() => resolve(site)), storage.root))
      throw Error('不能把数据目录或其上层目录作为项目')
    const info = await identify(resolve(site))
    const files = await paths(resolve(site), signal, info.engine === 'unity')
    const seed: Sources = {}
    // Even a Unity project containing only an enabled scene can own runtime
    // logic. Let the author choose whether to populate this isolated script.
    if (
      create &&
      !edits &&
      info.engine === 'unity' &&
      !files.some((p) => /^Assets\/GameEvolveGame\.cs(?:\.meta)?$/i.test(p))
    ) {
      seed['Assets/GameEvolveGame.cs'] = '// Runtime game entry\n'
      files.push('Assets/GameEvolveGame.cs')
      files.sort()
    }
    const allowed = files.filter((p) => authorable(info.engine, p))
    if (info.engine === 'unity') {
      if (entry && entry !== 'index.html') info.entry = entry
      if (!info.scenes.includes(info.entry) || !files.includes(info.entry))
        throw Error('请选择 Build Settings 中启用的 Unity 场景（Assets/… .unity）')
    }
    // Explicit lists (including []) remain closed; only the desktop can
    // carry forward an automatic grant from the same retained version.
    const autonomous =
      access === 'inherited' || (!edits && (access === 'automatic' || info.engine === 'unity'))
    const names = edits ?? (autonomous ? [] : allowed.filter((p) => /\.css$/i.test(p)))
    // A supplied allowlist (including []) always wins, even on a resumed redesign.
    if (!edits && !autonomous && (!names.length || visualScope === 'large')) {
      const fallback = entryHtml(entry)
      if (fallback) names.push(fallback)
    }
    if (!files.length || names.some((p) => !allowed.includes(p))) throw new Error('空站点或可编辑路径无效')
    const source = await realpath(site),
      output = resolve(out)
    await checkOutput(source, output)
    signal?.throwIfAborted()
    await mkdir(dirname(output), { recursive: true })
    await mkdir(output)
    const catalog = autonomous ? allowed.filter(automatic) : names
    return new Workspace(source, output, info, catalog, autonomous, files, names, visualScope, signal, seed)
  }

  async snapshot(asset?: import('../studio/assets.js').ArtworkInput) {
    await cloneTree(this.source, this.root, this.originals, this.seed, this.signal)
    if (asset) {
      if (this.info.engine !== 'web' || !this.originals.includes(asset.stamp.path))
        throw Error('原版本没有对应图片。')
      const { installAsset } = await import('../studio/artwork.js')
      await installAsset(this.root, asset)
    }
    await this.hashInput(this.root)
  }

  // A runner has its own Library and generated assets. Neither can reach the deliverable.
  async materialize(source: string, directory: string) {
    await cloneTree(source, directory, this.originals, {}, this.signal)
  }

  checkCancelled() {
    this.signal?.throwIfAborted()
  }
  // Reserve names in memory only. A rejected experiment must neither add
  // empty files to play/ nor make the next project.json refer to them.
  reserveModules(selection: string[]) {
    if (!this.autonomous || this.info.engine !== 'web') return
    const names = selection.filter((name) => !this.index.has(name) && creationModule(name))
    if (
      names.length + this.pending.size > 64 ||
      names.some((name) => this.originals.some((file) => file.toLowerCase() === name))
    )
      throw Error('模块名冲突或超过编辑范围。')
    for (const name of names) {
      this.pending.add(name)
      this.index.add(name)
      this.catalog.push(name)
    }
  }
  get retainedFiles() {
    return this.editable.filter((name) => !this.pending.has(name))
  }
  selectFiles(files: Sources) {
    const names = Object.keys(files)
    if (
      !this.autonomous ||
      names.some((p) => !this.index.has(p)) ||
      this.editable.some((p) => !Object.hasOwn(files, p))
    )
      throw Error('不能改变已授权文件的边界')
    if (
      names.length > 64 ||
      Object.values(files).reduce((n, v) => n + Buffer.byteLength(v), 0) > agentFileLimit
    )
      throw Error('累计编辑范围超过限制，请缩小阶段范围。')
    this.editable.splice(0, this.editable.length, ...names)
    return names
  }
  async investigate(name: string, limit = agentFileLimit) {
    // Reading retained files must still work during cancellation and final checkpointing.
    if (!this.index.has(name)) throw Error('不在可调查的源码范围：' + name)
    if (this.pending.has(name)) return ''
    const file = join(this.root, name)
    const stat = await lstat(file)
    if (!stat.isFile() || stat.nlink !== 1 || relative(file, await realpath(file)) || stat.size > limit)
      throw Error('文件过大、缺失或路径无效：' + name)
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(file))
    if (text.includes('\0') || (this.autonomous && privateText.test(text)))
      throw Error('已跳过二进制或疑似私密内容：' + name)
    return text
  }

  private async hashInput(directory: string) {
    this.digest = await indexInput(directory, this.output, this.originals, this.signal)
  }

  // The user's project is mutable. Retain its exact first input once; later
  // messages already point at independent experiment directories.
  async freeze(site: boolean, config?: string, project?: Project) {
    if (site && (!storage || !this.digest))
      await cloneTree(
        this.digest ? this.root : this.source,
        join(this.output, 'input'),
        this.originals,
        {},
        this.signal,
      )
    if (!this.digest) await this.hashInput(site ? join(this.output, 'input') : this.source)
    if (!config || !project) return
    const seed = join(this.output, 'seed')
    await mkdir(seed)
    const copy = structuredClone(project)
    if (copy.style.reference) copy.style.reference = await copyReference(config, copy.style.reference, seed)
    if (copy.style.artwork) {
      const path = join(dirname(config), copy.style.artwork)
      const info = await lstat(path).catch(() => undefined)
      if (info?.isFile() && info.nlink === 1 && info.size <= 12 * 1024 * 1024)
        await copyFile(path, join(seed, copy.style.artwork), constants.COPYFILE_EXCL)
    }
    const body = JSON.stringify(copy)
    await writeAtomic(join(seed, 'project.json'), body)
    const hash = createHash('sha256').update(body)
    for (const name of (await readdir(seed)).sort()) {
      if (name === 'project.json') continue
      hash.update(name)
      for await (const chunk of createReadStream(join(seed, name), { signal: this.signal }))
        hash.update(chunk)
    }
    return { project: copy, digest: hash.digest('hex') }
  }

  async read(limit = Infinity): Promise<Sources> {
    const result: Sources = {}
    for (const name of this.editable) {
      const text = await this.investigate(name, Infinity)
      limit -= Buffer.byteLength(text)
      if (limit < 0) throw Error('可编辑文件超过限制，请缩小 editable 范围')
      result[name] = text
    }
    return result
  }

  private async commit(original: Sources, changes: Sources) {
    if (!isDeepStrictEqual(await this.read(), original)) throw new Error('保留版本已被修改，停止采纳')
    const committed: string[] = []
    try {
      for (const [name, value] of Object.entries(changes)) {
        this.signal?.throwIfAborted()
        if (this.pending.has(name)) await writeFile(join(this.root, name), value, { flag: 'wx' })
        else await writeAtomic(join(this.root, name), value)
        committed.push(name)
        this.signal?.throwIfAborted()
      }
    } catch (error) {
      for (const name of committed.reverse()) {
        const file = join(this.root, name)
        if (!this.pending.has(name)) await writeAtomic(file, original[name]!)
        else if ((await lstat(file)).isFile() && (await readFile(file, 'utf8')) === changes[name])
          await unlink(file)
      }
      throw error
    }
    for (const name of committed) this.pending.delete(name)
  }

  async stageArtwork(data: Buffer) {
    const name = artworkName(data)
    await writeFile(join(this.output, name), data, { flag: 'wx' })
    if (!this.originals.includes(name)) this.artwork = { name, data }
    else if (!(await readFile(join(this.root, name))).equals(data)) throw Error('同名素材与当前插画冲突')
    return name
  }

  async trial(
    edits: Edit[] | Edit[][],
    assess: (root: string) => Promise<boolean>,
    allowRewrite = this.visualScope !== 'small',
    sparseWeb = false,
  ): Promise<boolean> {
    const original = await this.read()
    const changes: Sources = {}
    const layers = Array.isArray(edits[0]) ? (edits as Edit[][]) : [edits as Edit[]]
    for (const layer of layers) {
      Object.assign(changes, patch({ ...original, ...changes }, layer, allowRewrite))
    }
    const artwork = this.artwork
    const insert = artwork && Object.values(changes).some((value) => value.includes(artwork.name))
    const candidate = join(await realpath(tmpdir()), 'codex-' + randomUUID())
    if (contains(this.source, candidate) || contains(this.root, candidate))
      throw new Error('临时目录不能位于站点内')
    const sparse = sparseWeb && this.info.engine === 'web'
    const files = sparse
      ? Object.keys(changes)
      : this.info.engine === 'unity'
        ? [...this.editable]
        : await paths(this.root, this.signal)
    for (const name of Object.keys(changes)) {
      if (!this.pending.has(name) || sparse) continue
      if (files.some((file) => file.toLowerCase() === name)) throw Error('保留版本中已存在模块：' + name)
      files.push(name)
    }
    await mkdir(candidate, { mode: 0o700 })
    let keep: boolean
    try {
      await cloneTree(this.root, candidate, files, changes, this.signal)
      if (insert) {
        await writeFile(join(candidate, artwork.name), artwork.data, { flag: 'wx' })
        files.push(artwork.name)
      }
      const unmount = sparse ? mountTrial(candidate, this.root, this.published, files) : undefined
      try {
        keep = await assess(candidate)
      } finally {
        unmount?.()
      }
    } finally {
      await cleanTrial(candidate, files, this.info.engine === 'unity')
    }
    this.signal?.throwIfAborted()
    // Only the proposed substitutions cross back, never arbitrary files from the trial.
    if (keep) {
      if (insert) await writeFile(join(this.root, artwork.name), artwork.data, { flag: 'wx' })
      try {
        await this.commit(original, changes)
        for (const path of Object.keys(changes)) this.published.add(path)
        if (insert) this.published.add(artwork.name)
        if (insert) this.artwork = undefined
      } catch (e) {
        if (insert) {
          const path = join(this.root, artwork.name)
          if ((await readFile(path)).equals(artwork.data)) await unlink(path)
        }
        throw e
      }
    }
    return keep
  }
}

function artworkName(data: Buffer) {
  if (
    data.length < 16 ||
    data.length > 12 * 1024 * 1024 ||
    data.toString('ascii', 0, 4) !== 'RIFF' ||
    data.toString('ascii', 8, 12) !== 'WEBP' ||
    data.readUInt32LE(4) + 8 !== data.length
  )
    throw Error('插画不是有效的 WebP')
  return 'ge-art-' + createHash('sha256').update(data).digest('hex') + '.webp'
}

/** A retry can reuse only a content-addressed asset from the adjacent experiment. */
export async function restoreArtwork(ws: Workspace, output: string, selected?: string) {
  if (relative(await realpath(output), resolve(output))) throw Error('拒绝链接的素材目录')
  const names = (await readdir(output)).filter((name) => /^ge-art-[a-f0-9]{64}\.webp$/.test(name))
  const name = selected ? names.find((n) => n === selected) : names.length === 1 ? names[0] : undefined
  if (!name) return
  const file = join(output, name)
  const stat = await lstat(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 12 * 1024 * 1024) throw Error('插画文件无效')
  const data = await readFile(file)
  if (artworkName(data) !== name) throw Error('插画内容已变化')
  return ws.stageArtwork(data)
}
