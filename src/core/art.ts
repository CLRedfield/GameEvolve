import { lstat, open, readFile, realpath } from 'node:fs/promises'
import { z } from 'zod'
import { dirname, join } from 'node:path'
import type { GameAdapter } from '../adapters/index.js'
import type { Workspace } from './workspace.js'
import { designFrame, designNotes, type Dependencies, type Project, type DesignRequest } from './contracts.js'

// Deterministic user choices outrank the planner. In particular, do not read
// arbitrary game text as a request to spend another image generation.
const prohibit =
  /(?:不要|不必|无需|跳过|禁止|别|不需要|不用|不)(?:再|去|用|调用|使用|先|额外|重新|自动|进行|任何|新的|做|画|生成|帮我|给我|为我|[ \t]){0,8}(?:生成.{0,4}图|生图|出图|示意图|概念图|效果图|设计稿|image[ _-]?gen)|(?:no|skip|without|do not|don't)\s+(?:use\s+)?(?:image[ _-]?gen|image generation|mockups?|generat\w* images?)/i
export function allowsConcept(mode: Dependencies['imageMode'], request: string) {
  return mode !== 'off' && !prohibit.test(request)
}
export function artDecision(
  mode: Dependencies['imageMode'],
  project: Project,
  request: string,
  requested = false,
) {
  const skip = (reason: string) => ({ needed: false, reason })
  if (!allowsConcept(mode, request)) return skip('已禁止生成示意图')
  if (!project.max_rounds) return skip('仅评审，不生成示意图')
  if (mode === 'always') return { needed: true, reason: '用户指定整屏示意图' }
  if (requested) return { needed: true, reason: 'Agent 根据当前目标选择制作参考图' }
  if (project.style.reference) return skip('沿用已验证参考图')
  return project.style.concept ?? skip('未选择制作参考图')
}

export function applyGuidance(project: Project, lines: string[]) {
  for (const text of lines) project.style.refinements.push('玩家反馈：' + text)
}

/** A generated reference is a local image artifact, not a model-selected path. */
async function checkedConcept(output: string, name: string, backdrop = false) {
  if (backdrop ? name !== 'backdrop.png' : !/^concept(?:-2)?\.(png|jpe?g|webp)$/i.test(name))
    throw new Error('设计稿文件名无效')
  const path = join(output, name)
  const info = await lstat(path)
  if (!info.isFile() || info.nlink !== 1 || dirname(await realpath(path)) !== (await realpath(output))) {
    throw new Error('设计稿必须是输出目录内的独立图片')
  }
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(12)
    const { bytesRead } = await file.read(header)
    const valid = /\.png$/i.test(name)
      ? header.toString('hex', 0, 8) === '89504e470d0a1a0a'
      : /\.webp$/i.test(name)
        ? header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8) === 'WEBP'
        : header.toString('hex', 0, 3) === 'ffd8ff'
    if (bytesRead !== header.length || !valid) throw new Error('设计稿不是有效的 PNG、JPEG 或 WebP 图片')
  } finally {
    await file.close()
  }
  return name
}

// The whole design and a clean illustration are different assets. Unknown
// feasibility can invalidate the former while the latter is verifiable locally.
const illustrationRecord = z.object({
  image: z.string(),
  accepted: z.boolean(),
  checks: z.array(z.object({ criterion: z.string(), verdict: z.enum(['pass', 'unknown']) })).length(5),
  illustration: z.object({
    x: z.number().min(0).max(1000),
    y: z.number().min(0).max(1000),
    width: z.number().min(100).max(1000),
    height: z.number().min(100).max(1000),
  }),
})

/** Large redesigns start from an inspected concept. Other automatic requests
 * may use optional evidence; an explicit opt-out always wins. */
export class ArtDirector {
  private attempted = false
  blocked?: string

  constructor(
    private readonly deps: Dependencies,
    private readonly ws: Workspace,
    private readonly browser: Pick<GameAdapter, 'inspect' | 'illustration'>,
    private readonly resumed: boolean,
    private readonly hasStart = () => false,
  ) {}

  private async extract(project: Project, accepted: string | null, illustration: boolean) {
    if (!this.browser.illustration || !illustration) return
    const { output } = this.ws
    const manifest = join(output, 'concept.json')
    const info = await lstat(manifest).catch(() => undefined)
    if (!info?.isFile() || info.nlink !== 1 || info.size > 1024 * 1024) return
    const parsed = illustrationRecord.safeParse(JSON.parse(await readFile(manifest, 'utf8')))
    if (!parsed.success) return
    const { illustration: box, image, checks, accepted: passed } = parsed.data
    if (passed !== !!accepted || (accepted && image !== accepted)) return
    if (checks.some((c) => c.verdict !== 'pass' && c.criterion !== '现有资源可落地性')) return
    if (box.x + box.width > 1000 || box.y + box.height > 1000 || box.width * box.height > 600000) return
    const path = join(output, await checkedConcept(output, image))
    if ((await lstat(path)).size > 24 * 1024 * 1024) return
    const data = await this.browser.illustration(await readFile(path), box)
    project.style.artwork = await this.ws.stageArtwork(data)
    project.style.artworkKind = 'illustration'
    this.deps.log('独立插画 · 已从纯场景区提取 WebP，仅在候选引用并通过复测后写入游戏')
  }

  private async stageBackdrop(project: Project) {
    const { model, signal, log } = this.deps
    if (
      !this.browser.illustration ||
      !model?.backdrop ||
      !project.style.blueprint ||
      !project.style.reference
    )
      return false
    const { output } = this.ws
    try {
      const file = await model.backdrop(structuredClone(project), output)
      signal?.throwIfAborted()
      if (!file) return false
      const name = await checkedConcept(output, file, true)
      const image = await readFile(join(output, name))
      if (image.equals(await readFile(join(output, project.style.reference)))) return false
      const content = await this.browser.illustration(image, { x: 0, y: 0, width: 1000, height: 1000 })
      project.style.artwork = await this.ws.stageArtwork(content)
      project.style.artworkKind = 'backdrop'
      log('独立原画 · 已核验完整场景，真实按钮、文字和状态另行实现')
      return true
    } catch {
      signal?.throwIfAborted()
      return false
    }
  }

  /** Existing approved design, new task. Only an explicit request for a
   * scene plate can use the image allowance here; ordinary continuations reuse. */
  async completeBackground(project: Project, request: string) {
    if (
      this.attempted ||
      !allowsConcept(this.deps.imageMode, request) ||
      !project.max_rounds ||
      this.deps.controller?.current.strategy === 'plan' ||
      !/^reference\.(png|jpe?g|webp)$/i.test(project.style.reference ?? '')
    )
      return
    this.attempted = true
    if (!(await this.stageBackdrop(project)))
      this.blocked =
        '未取得通过检查的无字场景原画。我保留了原来的设计稿和游戏。请检查订阅生图通道，或选择沿用原素材。'
  }

  async prepare(
    project: Project,
    request: string,
    options: DesignRequest & { requested?: boolean; capture?: string } = {},
  ) {
    const { requested, illustration = this.deps.profile?.visualScope === 'large' } = options
    const { model, imageMode, log, signal } = this.deps
    if (!model?.concept || this.deps.controller?.current.strategy === 'plan') return
    // Only an explicit agent action or the user's image policy can initiate a request.
    // In the standalone model API the direction itself carries the concept decision.
    const decision = artDecision(imageMode, project, request, requested || (!imageMode && !this.resumed))
    if (!decision.needed) {
      log('示意图 · ' + decision.reason)
      return
    }
    const strict = imageMode === 'always' || options.required
    if (this.attempted) {
      if (strict) this.blocked = '本次已请求过示意图，新的设计方向请从保留版继续。'
      else log('示意图 · 本次已尝试生图，改用实机核对新引导')
      return
    }
    this.attempted = true
    log('ImageGen · ' + decision.reason)
    const { root, output } = this.ws
    if (!options.capture && this.resumed && !this.hasStart()) {
      const { steps, state, ...view } = project.scenarios[0]
      const discovery = await this.browser.inspect(root, view, output)
      if (discovery.errors.length || discovery.image !== 'start.png')
        throw Error(discovery.errors[0] ?? '无法采集配置首屏')
    }
    const { capture = 'start.png', requested: _, ...design } = options
    if (capture !== 'start.png' && !/^evidence\/(?:round-0|stage-\d+)\/\d+\/\d+\.png$/.test(capture))
      throw Error('无法确认设计稿对应的回放画面')
    const name = await model.concept(structuredClone(project), output, join(output, capture), design)
    signal?.throwIfAborted()
    if (name !== null) {
      project.style.reference = await checkedConcept(output, name)
      delete project.style.blueprint
      const manifest = join(output, 'concept.json')
      const info = await lstat(manifest).catch(() => undefined)
      if (info?.isFile() && info.nlink === 1 && info.size < 1024 * 1024) {
        const record = z
          .object({
            accepted: z.literal(true),
            image: z.literal(name),
            blueprint: designNotes.extend({ frame: designFrame }),
          })
          .safeParse(JSON.parse(await readFile(manifest, 'utf8')))
        if (record.success) project.style.blueprint = record.data.blueprint
      }
      log('已锁定本轮设计参考：' + name)
    } else if (strict) {
      this.blocked =
        '整屏示意图还没有通过核验。我保留了实机检查，没有改游戏。可以检查生图通道或调整设计要求后重试，也可以选择「不生成」。'
      return
    } else if (imageMode) {
      log('示意图 · 未采纳整屏稿，改用实机和风格卡继续，保留全部功能检查')
    }
    if (imageMode && project.max_rounds) {
      // The second slot is shared by a corrected UI concept and a clean plate.
      // A rejection, consent decline or transport error never opens a third slot.
      if (
        illustration &&
        options.required &&
        name === 'concept.png' &&
        project.style.blueprint &&
        !(await lstat(join(output, 'concept-first.json')).catch(() => undefined))
      ) {
        if (await this.stageBackdrop(project)) return
        log('独立原画 · 没有可用整幅原画，尝试提取经核验的纯插画区域')
      }
      try {
        await this.extract(project, name, illustration)
      } catch {
        signal?.throwIfAborted()
        log('独立插画 · 无法安全提取，将使用可编辑文件内的图形')
      }
    }
  }
}
