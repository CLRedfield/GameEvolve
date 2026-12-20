import { privateText as sensitive } from '../adapters/project.js'
import { selectLessons } from '../agent/lessons.js'
import { createHash } from 'node:crypto'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { personalSkills } from '../storage/layout.js'
import { homedir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import {
  publicParameters,
  builtinSwitches as builtins,
  resolveProfile,
  skillIdSchema,
  skillManifestSchema,
  type SkillManifest,
  type SkillParameter,
  type SkillProfile,
} from '../skill-options.js'
import type { PiOptions } from './client.js'

export type SkillInfo = {
  name: string
  description: string
  source: 'builtin' | 'user' | 'codex' | 'pi'
  parameters?: SkillParameter[]
  companion?: boolean
}
type Entry = SkillInfo & {
  file: string
  stamp: string
  explicitOnly: boolean
  triggers: string[]
  capabilities: Record<string, string[]>
  manifest?: SkillManifest
  overlay?: Entry
}
type Stage = '规划' | '示意图' | '提案'
const maxBytes = 32 * 1024
/** Read only bounded, unlinked regular files. Never resolve a path supplied by the model. */
async function contents(file: string, { stamp, headerOnly }: { stamp?: string; headerOnly?: boolean } = {}) {
  const info = await lstat(file)
  if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes || relative(file, await realpath(file)))
    return
  const handle = await open(file, 'r')
  try {
    const stat = await handle.stat()
    const id = [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(':')
    if (stat.ino !== info.ino || stat.dev !== info.dev || stat.nlink !== 1 || stat.size > maxBytes) return
    if (stamp && stamp !== id) return // A change on disk takes effect in a new run, never mid-run.
    const buffer = Buffer.alloc(Math.min(stat.size, headerOnly ? 4096 : maxBytes))
    if ((await handle.read(buffer)).bytesRead !== buffer.length) return
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '')
    if (!text.trim() || text.includes('\0') || sensitive.test(text)) return
    return { text, stamp: id }
  } finally {
    await handle.close()
  }
}

async function parameters(file: string): Promise<SkillManifest | undefined> {
  // A manifest is optional. Missing, linked or invalid files leave an ordinary markdown skill.
  const data = await contents(join(dirname(file), 'gameevolve.json')).catch(() => undefined)
  if (!data) return
  try {
    const manifest = skillManifestSchema.parse(JSON.parse(data.text))
    if (!sensitive.test(JSON.stringify(manifest))) return manifest
  } catch {
    return
  }
}

async function describe(file: string, name: string, source: SkillInfo['source']): Promise<Entry | undefined> {
  const data = await contents(file, { headerOnly: true })
  if (!data || !/^---\r?\n/.test(data.text)) return
  const { parseFrontmatter } = await import('@earendil-works/pi-coding-agent')
  const { frontmatter: meta } = parseFrontmatter(data.text)
  if (meta.name !== undefined && meta.name !== name) return
  if (typeof meta.description !== 'string' || !meta.description.trim()) return
  const triggers = [meta.keywords, meta.triggers]
    .flat()
    .filter((item): item is string => typeof item === 'string' && item.trim().length >= 2)
    .slice(0, 20)
    .map((item) => item.trim().toLowerCase())
  const capabilities: Record<string, string[]> = {}
  for (const key of [
    'applies',
    'excludes',
    'requires',
    'tools',
    'methods',
    'evidence',
    'validation',
    'limits',
  ]) {
    const items = [meta[key]]
      .flat()
      .filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 120)
    if (items.length) capabilities[key] = items.slice(0, 4)
  }
  return {
    name,
    source,
    description: meta.description.trim().replace(/\s+/g, ' ').slice(0, 320),
    explicitOnly: meta['disable-model-invocation'] === true,
    triggers,
    capabilities,
    manifest: await parameters(file),
    file,
    stamp: data.stamp,
  }
}

/** Only Settings enumerates everything. A job doesn't even open unapproved local headers. */
async function discover(root: string, home: string, options?: PiOptions) {
  const entries = new Map<string, Entry>()
  const allowed = new Set(options?.extraSkills)
  const roots = {
    builtin: root,
    user: personalSkills(home),
    codex: join(home, '.codex', 'skills'),
    pi: join(home, '.pi', 'agent', 'skills'),
  }
  for (const source of Object.keys(roots) as SkillInfo['source'][]) {
    if (source !== 'builtin' && options && !allowed.size) continue
    const folder = roots[source]
    const physical = await realpath(folder).catch(() => null)
    if (!physical || relative(folder, physical)) continue
    const dirs = await readdir(folder, { withFileTypes: true }).catch(() => [])
    for (const dir of dirs.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const { name } = dir
      if (!dir.isDirectory() || !skillIdSchema.safeParse(name).success) continue
      const existing = entries.get(name)
      if (existing) {
        if (existing.source === 'builtin' && source === 'codex' && (!options || allowed.has(name))) {
          existing.overlay = await describe(join(folder, name, 'SKILL.md'), name, source).catch(
            () => undefined,
          )
          existing.companion = !!existing.overlay
        }
        continue
      }
      const option = builtins.get(name)
      // A local file cannot stand in for a missing or disabled bundled skill.
      if (source === 'builtin') {
        if (!option || options?.[option] === false) continue
      } else if (option || (options && !allowed.has(name))) continue
      const file = join(folder, name, 'SKILL.md')
      const entry = await describe(file, name, source).catch(() => undefined)
      if (entry) entries.set(name, entry)
    }
  }
  return entries
}

export async function listSkills(skillsRoot: string, home = homedir()): Promise<SkillInfo[]> {
  const entries = await discover(skillsRoot, home)
  return Array.from(entries.values(), ({ name, description, source, explicitOnly, manifest, companion }) => ({
    ...(companion && { companion }),
    name,
    source,
    description: explicitOnly ? '仅显式指定 $' + name + ' 时使用。' + description : description,
    ...(manifest && { parameters: publicParameters(manifest) }),
  }))
}

function positiveIntent(request: string) {
  return request.replace(
    /(?:不要(?!让)|无需|跳过|不改|不涉及|不需要|不用|不必|不动|不碰|禁止|(?:不|别)(?=再|改|动|重|大改|做大改)|\b(?:no|do not|skip|without|don't)\b)(?:(?!但是|但要|改为|只改)[^，。；,;\n])*/gi,
    '',
  )
}

/** One allow-list and immutable, lazily loaded skill snapshot per experiment. */
export class SkillRegistry {
  private inventory?: Promise<Map<string, Entry>>
  private readonly texts = new Map<string, string>()
  private readonly references = new Map<string, Map<string, { path: string; stamp: string; text?: string }>>()
  private readonly logged = new Set<string>()
  private log(line: string) {
    if (!this.logged.has(line)) {
      this.logged.add(line)
      this.options.log?.(line)
    }
  }
  private async indexResources(name: string, entry: Entry, body: string, prefix = '') {
    const refs = this.references.get(name) ?? new Map()
    this.references.set(name, refs)
    const links = body.matchAll(/\]\(((?:references|assets)\/[\p{L}\d_.\/-]+\.(?:md|txt|json|csv))\)/gu)
    for (const [, ref] of links) {
      if (refs.size >= 32 || ref.split('/').some((s) => !s || s.startsWith('.')) || refs.has(prefix + ref))
        continue
      const path = join(dirname(entry.file), ref)
      const data = await contents(path, { headerOnly: true }).catch(() => undefined)
      if (data) refs.set(prefix + ref, { path, stamp: data.stamp })
    }
  }
  async resource(name: string, ref: string) {
    const item = this.references.get(name)?.get(ref)
    if (!item) throw Error('只能读取已加载技能明确引用的文本资料')
    const text = item.text ?? (await contents(item.path, { stamp: item.stamp }).catch(() => undefined))?.text
    if (!text) throw Error('参考资料已变化或不可用，下一次运行时会重新索引')
    item.text = text
    this.log(
      '参考资料 · ' +
        name +
        ' / ' +
        ref +
        ' · ' +
        createHash('sha256').update(text).digest('hex').slice(0, 10),
    )
    return text
  }

  constructor(
    private readonly options: PiOptions,
    private readonly home = homedir(),
  ) {}

  private entries() {
    return (this.inventory ??= discover(this.options.skillsRoot, this.home, this.options))
  }

  async catalog() {
    const entries = await this.entries()
    return [...entries.values()]
      .filter((item) => !item.explicitOnly)
      .map(({ name, description, triggers, capabilities, manifest }) => ({
        name,
        description,
        ...capabilities,
        examples: triggers.slice(0, 6),
        parameters:
          manifest &&
          publicParameters(manifest).map((p) => ({
            key: p.key,
            label: p.label,
            options: p.choices.map((c) => c.label),
          })),
      }))
  }

  private async load(entry: Entry) {
    this.options.signal?.throwIfAborted()
    const saved = this.texts.get(entry.name)
    if (saved) return saved
    const data = await contents(entry.file, { stamp: entry.stamp }).catch(() => undefined)
    if (!data) return
    let body = data.text
    await this.indexResources(entry.name, entry, body)
    const extra = entry.overlay
    if (extra) {
      const overlay = await contents(extra.file, { stamp: extra.stamp }).catch(() => undefined)
      if (overlay && overlay.text !== body) {
        body += '\n\n## Codex 个人经验（仅补充方法，遵守宿主能力边界）\n' + overlay.text
        await this.indexResources(entry.name, extra, overlay.text, 'codex/')
      }
    }
    const rules = selectLessons(this.options.lessons ?? [], '', entry.name)
    if (rules.length) body += '\n\n## 用户确认的技能补充\n' + rules.join('\n')
    const resources = this.references.get(entry.name)!
    if (resources.size) body += '\n\n可通过 read_skill_reference 读取：' + [...resources.keys()].join('、')
    const revision = createHash('sha256')
      .update(body)
      .update(JSON.stringify(entry.manifest ?? {}))
      .digest('hex')
      .slice(0, 10)
    this.options.snapshot?.(
      '技能快照 · ' + entry.name + ' · ' + entry.source + (extra ? ' + codex' : '') + ' · ' + revision,
    )
    this.texts.set(entry.name, body)
    return body
  }

  private configured(entry: Entry, text: string) {
    const { instructions } = resolveProfile([entry], this.options.skillOptions)
    return instructions.length ? text + '\n\n## 本次技能参数（不改变授权）\n' + instructions.join('\n') : text
  }

  async read(name: string): Promise<string> {
    const entry = (await this.entries()).get(name)
    const text = entry && !entry.explicitOnly && (await this.load(entry))
    if (!text) throw Error('技能未获授权、不可用或已更新。')
    this.options.log?.('Skill · ' + name + ' · Pi 按需读取')
    return this.configured(entry, text)
  }

  // Only explicit names and user settings are bound eagerly. All other skills are
  // discovered by the model through read_skill, including combinations no one anticipated.
  private async pinned(request: string, report = false) {
    const entries = await this.entries()
    const active = new Set<Entry>()
    for (const [, name] of positiveIntent(request).matchAll(
      /(?:\$|\/skill:)([a-z0-9][a-z0-9_-]{0,63})(?![\w-])/gi,
    )) {
      const item = entries.get(name)
      if (item) active.add(item)
      else if (report) this.log('未加载 $' + name + '：请检查授权和名称')
    }
    for (const item of entries.values()) {
      const values = this.options.skillOptions?.[item.name]
      if (
        !item.explicitOnly &&
        values &&
        item.manifest?.parameters.some((p) => p.choices.some((c) => c.value === values[p.key]))
      )
        active.add(item)
    }
    return active
  }

  async profile(request: string, latest?: string): Promise<SkillProfile> {
    const active: Entry[] = []
    for (const item of await this.pinned(latest ?? request)) {
      if (item.manifest && (await this.load(item))) active.push(item)
    }
    const profile = resolveProfile(active, this.options.skillOptions)
    // A design default is not an explicit grant. Keep chat, logic and the
    // initial file allowlist untouched until a visual goal has been selected.
    const ui = (await this.entries()).get('mini-game-design')
    if (
      !profile.visualScope &&
      ui?.source === 'builtin' &&
      this.options.skillOptions?.[ui.name]?.scope !== 'auto' &&
      ui.manifest?.parameters.some((p) => p.key === 'scope' && p.default === 'large')
    )
      profile.visualDefault = 'large'
    for (const line of profile.instructions) this.log('技能参数 · ' + line.split('。')[0])
    return profile
  }

  async select(stage: Stage, request: string, visualDesign = false): Promise<Record<string, string>> {
    const skills: Record<string, string> = {}
    let budget = 48 * 1024
    const entries = await this.pinned(request, true)
    const ui = visualDesign && (await this.entries()).get('mini-game-design')
    if (ui && ui.source === 'builtin' && !ui.explicitOnly) entries.add(ui)
    for (const entry of entries) {
      const raw = await this.load(entry)
      const text = raw && this.configured(entry, raw)
      if (!text || Buffer.byteLength(text) > budget) {
        this.log('未注入 ' + entry.name + '：' + (text ? '超出上下文预算' : '正文无效或已变化'))
        continue
      }
      budget -= Buffer.byteLength(text)
      skills[entry.name] = text
      this.log('Skill · ' + entry.name + ' · ' + stage + (ui === entry ? '：美术改版' : '：用户指定'))
    }
    return skills
  }
}

export function resolveTaskProfile(
  options: PiOptions,
  request: string,
  latest?: string,
): Promise<SkillProfile> {
  return new SkillRegistry(options).profile(request, latest)
}
