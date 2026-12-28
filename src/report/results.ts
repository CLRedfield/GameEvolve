/** Narrow, read-only filesystem boundary for the desktop renderer. */
import { lstat, open, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { z } from 'zod'
import { WorldSchema, buttonProof, buttonImage, buttonPoses } from '../browser/contracts.js'
import { timeline } from '../core/timeline.js'
import { observeStep } from '../core/observation.js'
import { regression } from '../core/review.js'
import {
  changedPath,
  changeStatsSchema,
  parseRetained,
  previewPatch,
  type ChangeStats,
  type PatchPreview,
} from '../core/changes.js'

const files = {
  folder: '',
  report: 'index.html',
  config: 'project.json',
  play: 'play',
  patch: 'changes.patch',
}
export type ArtifactKind = keyof typeof files
const maxBytes = 16 * 1024 * 1024
const signature = Buffer.from('89504e470d0a1a0a', 'hex')
const text = z.string()
const list = z.array(text)

// z.object strips unlisted keys: never include source edits, raw probes or game state in a summary.
const style = z.object({
  version: z.int().positive().optional(),
  name: text,
  brief: text,
  rules: list,
  palette: z.record(text, z.string().regex(/^#[a-f0-9]{6}$/i)).default({}),
  alternatives: list.default([]),
  refinements: list.default([]),
})
const concept = z.object({
  provider: text,
  model: text,
  accepted: z.boolean(),
  reason: text,
  prompt: text.max(5000),
  image: text.regex(/^concept(?:-2)?\.(?:png|jpe?g|webp)$/i).nullable(),
  frame: z
    .object({ scenario: text.max(120), step: text.max(120) })
    .optional()
    .catch(undefined),
  negatives: list.default([]),
  checks: z
    .array(
      z.object({
        criterion: text,
        verdict: z.enum(['pass', 'fail', 'unknown']),
        evidence: text,
      }),
    )
    .default([]),
})
const issue = z.object({
  id: text.default(''),
  scenario: text,
  step: text,
  probe: text,
  kind: text,
  message: text,
  actual: text,
  target: text,
  shortfall: z.number().default(0),
})
const round = z.object({
  index: z.int().nonnegative(),
  decision: text,
  parent: z.int().nonnegative().optional(),
  prototype: z.boolean().optional(),
  errors: list.optional(),
  reason: text,
  hypothesis: text.default(''),
  refinement: text.default(''),
  edits: z
    .array(z.object({ path: changedPath }))
    .max(32)
    .catch([]),
  visual: z
    .object({
      summary: text.default(''),
      buttonProof: buttonProof.optional().catch(undefined),
      previewFrame: z
        .object({ scene: z.int().nonnegative(), step: z.int().nonnegative() })
        .optional()
        .catch(undefined),
    })
    .optional(),
  issues: z.array(issue),
  captures: z.array(
    z.object({
      scenario: text,
      errors: list.optional(),
      opening: WorldSchema.optional(),
      frames: z.array(
        z.object({
          step: text,
          image: text,
          time_ms: z.number().optional(),
          input_ms: z.number().optional(),
          input: z.enum(['click', 'key', 'point', 'drag']).optional(),
          world: WorldSchema.optional(),
          state: z.record(text, z.unknown()).optional(),
        }),
      ),
    }),
  ),
})
// Allow only aggregated acceptance measurements. Do not expose probe text,
// arbitrary fields in the state snapshot, or target values from a recipe.
const readings = z
  .array(
    z.object({
      metric: z.enum([
        'state',
        'text',
        'p95',
        'response_ms',
        'font',
        'width',
        'height',
        'ready',
        'scene',
        'component',
      ]),
      key: text.max(120),
      step: text.max(120).optional(),
      scenario: text.max(120).optional(),
      passed: z.int().nonnegative(),
      count: z.int().nonnegative(),
      mean: z.number().optional(),
    }),
  )
  .max(128)
const result = z.object({
  criteria: z
    .object({ targets: z.array(z.object({ scenario: text.max(120) })).max(128) })
    .optional()
    .catch(undefined),
  measured: z.object({ baseline: readings, retained: readings }).optional().catch(undefined),
  artwork: z
    .string()
    .regex(/^ge-art-[a-f0-9]{64}\.webp$/)
    .optional(),
  style,
  reason: text.default(''),
  best: z.int().nonnegative().default(0),
  changes: changeStatsSchema.optional().catch(undefined),
  engine: z.enum(['unity', 'web']).optional(),
  stages: z
    .array(z.object({ title: text, status: text, start: z.int(), end: z.int(), reason: text }))
    .max(128)
    .optional(),
  pending: z.array(text).max(24).optional(),
  rounds: z.array(round).default([]),
})

type RecordedRound = z.infer<typeof round>

function forkBlock(item: RecordedRound, index: number, rounds: RecordedRound[]) {
  if (item.decision !== 'rejected') return
  const before = rounds
    .slice(0, item.parent === undefined ? index : item.parent + 1)
    .findLast((r) => r.decision === 'accepted' || r.decision === 'baseline')
  if (
    !before ||
    !item.edits.length ||
    !item.captures.length ||
    !item.errors ||
    item.captures.some((c) => !c.frames.length || !c.errors)
  )
    return '没有完整的试改和回放记录'
  if (
    item.errors.length ||
    item.captures.some((c) => c.errors?.length) ||
    item.issues.some((i) => i.kind === 'answer' || i.kind.startsWith('target:'))
  )
    return '回放或辨识检查未通过'
  const checks = (r: RecordedRound) => ({ captures: [], errors: [], issues: r.issues, visual: {} })
  return regression(checks(before), checks(item))
}

// Measured UI repairs may skip visual review. Open the repaired control rather
// than the first screenshot (usually the unchanged main menu). A score, timing
// or internal state change alone says nothing about which image to display.
function repairedFrame(item: RecordedRound, index: number, rounds: RecordedRound[]) {
  if (
    item.decision !== 'accepted' ||
    item.index !== index ||
    item.parent === undefined ||
    item.parent >= index
  )
    return
  const before = rounds[item.parent]
  if (before?.index !== item.parent) return
  const key = (i: RecordedRound['issues'][number]) => JSON.stringify([i.scenario, i.step, i.probe, i.kind])
  const remaining = new Set(item.issues.map(key))
  for (const kinds of [
    ['target:text', 'target:font', 'target:width', 'target:height'],
    ['hidden', 'clipped', 'occluded', 'contrast', 'font', 'size'],
  ]) {
    for (const issue of before.issues) {
      if (!kinds.includes(issue.kind) || remaining.has(key(issue))) continue
      const scene = item.captures.findIndex((c) => c.scenario === issue.scenario)
      const old = before.captures[scene]
      if (!old || old.scenario !== issue.scenario) continue
      const step = item.captures[scene].frames.findIndex((f) => f.step === issue.step)
      if (step >= 0 && old.frames[step]?.step === issue.step) return { scene, step }
    }
  }
}

function preview(item: RecordedRound, index: number, rounds: RecordedRound[]) {
  const { captures, visual, edits, errors, ...fields } = item
  const previewFrame = visual?.previewFrame ?? repairedFrame(item, index, rounds)
  return {
    ...fields,
    forkBlock: forkBlock(item, index, rounds),
    files: [...new Set(edits.map(({ path }) => path))],
    summary: visual?.summary ?? '',
    ...(visual?.buttonProof && { testedButton: visual.buttonProof.selector }),
    ...(previewFrame && { previewFrame }),
    captures: captures.map((capture) => ({
      scenario: capture.scenario,
      ...(capture.frames.some((f) => f.world) && {
        observations: capture.frames.map((_, i) => observeStep(capture, i)),
      }),
      ...(capture.frames.some((f) => f.input_ms !== undefined) &&
        capture.frames.every((f) => f.time_ms !== undefined) && {
          timeline: timeline(
            capture.frames.map((f) => ({ ...f, time_ms: f.time_ms!, state: f.state ?? {} })),
          ),
        }),
      steps: capture.frames.map((frame) => frame.step),
    })),
  }
}

export type Summary = Record<`has_${ArtifactKind | 'start'}`, boolean> & {
  signals?: string[]
  preferences?: string
  hasReference?: boolean
  locked?: boolean
  coverage?: {
    scenes: number
    steps: number
    clicks: number
    keys: number
    focus: number
    editable: string[]
    patience: number
  }
  artwork?: string
  error: string
  reason: string
  best: number
  style: Partial<z.infer<typeof style>>
  concept?: Pick<z.infer<typeof concept>, 'accepted' | 'reason' | 'provider' | 'model' | 'frame'> & {
    hasImage: boolean
  }
  changes?: ChangeStats
  engine?: 'unity' | 'web'
  stages?: z.infer<typeof result>['stages']
  pending?: string[]
  measured?: z.infer<typeof result>['measured']
  rounds: ReturnType<typeof preview>[]
}

/** Accept only names from constants or verified numeric indices, never manifest paths. */
async function checked(output: string, name: string, directory = false): Promise<string | undefined> {
  if (!isAbsolute(output)) return
  try {
    let path = output
    for (const part of ['', ...name.split('/')]) {
      path = join(path, part)
      if ((await lstat(path)).isSymbolicLink()) return
    }
    if (relative(path, await realpath(path))) return
    const info = await lstat(path)
    if (directory ? info.isDirectory() : info.isFile() && info.nlink === 1 && info.size > 0) return path
  } catch {
    // A running job may not have produced this artifact yet.
  }
}

export async function artifact(output: string, kind: ArtifactKind): Promise<string> {
  if (!Object.hasOwn(files, kind)) throw new Error('未知的结果类型')
  const path = await checked(output, files[kind], kind === 'folder' || kind === 'play')
  if (!path) throw new Error('该结果还未生成或已不可用')
  return path
}

async function read(path: string, limit = maxBytes): Promise<Buffer> {
  const file = await open(path, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.nlink !== 1 || relative(path, await realpath(path)))
      throw new Error('文件已变更')
    if (info.size > limit) throw new Error('结果过大，请在输出目录内查看')
    const buffer = Buffer.alloc(info.size)
    const { bytesRead } = await file.read(buffer)
    if (bytesRead !== info.size) throw new Error('结果仍在写入')
    return buffer
  } finally {
    await file.close()
  }
}

// Keep a single bounded manifest, not a parsed report with the user's state,
// source snippets, or screenshots. Always recheck the file and each image.
const shotName = (round: number, scene: number, step: number) =>
  'evidence/round-' + round + '/' + scene + '/' + String(step + 1).padStart(2, '0') + '.png'
type Shots = Map<string, string>
let lastShots: { path: string; stamp: string; names: Shots } | undefined

// Later experiments may add a route which the parent version never recorded
// in its own round. It DID play that route twice before the edit. Only pair
// the verified repeat with that exact parent, never a different source version.
const repeatCheck = z.object({
  errors: list.length(0),
  captures: z.array(
    z.object({
      scenario: text,
      errors: list.length(0),
      frames: z.array(z.object({ step: text, image: text })).min(1),
    }),
  ),
})
async function stageShots(output: string, data: z.infer<typeof result>, names: Shots) {
  const extra = new Map<number, RecordedRound['captures']>()
  const { rounds, stages } = data
  if (!stages || stages.length < 2) return extra
  for (const [i, stage] of stages.entries()) {
    if (!i || stage.start < 0 || stage.end <= stage.start || stage.end >= rounds.length) continue
    const child = rounds[stage.start + 1]
    const parent = rounds
      .slice(0, stage.start + 1)
      .findLast((r) => r.decision === 'accepted' || r.decision === 'baseline')
    if (
      !parent ||
      parent.index !== child.parent ||
      rounds[parent.index] !== parent ||
      child.index !== stage.start + 1
    )
      continue
    const start = parent.captures.length + (extra.get(parent.index)?.length ?? 0)
    if (child.captures.length <= start) continue
    const folder = 'evidence/stage-' + (i + 1) + '-repeat/'
    const manifest = await checked(output, folder + 'check.json')
    if (!manifest) continue
    try {
      const { captures } = repeatCheck.parse(JSON.parse((await read(manifest)).toString('utf8')))
      if (
        captures.length !== child.captures.length ||
        !captures.every((c, s) => {
          const candidate = child.captures[s]
          return (
            c.scenario === candidate.scenario &&
            c.frames.length === candidate.frames.length &&
            c.frames.every(
              (frame, f) =>
                frame.step === candidate.frames[f].step &&
                frame.image === folder + s + '/' + String(f + 1).padStart(2, '0') + '.png',
            )
          )
        })
      )
        continue
      const additions = extra.get(parent.index) ?? []
      for (let s = start; s < captures.length; s++) {
        additions.push(captures[s])
        captures[s].frames.forEach((frame, f) => names.set(shotName(parent.index, s, f), frame.image))
      }
      extra.set(parent.index, additions)
    } catch {
      // Older or unfinished repeats still allow the candidate to be viewed alone.
    }
  }
  return extra
}
async function stamp(path: string) {
  const s = await lstat(path, { bigint: true })
  return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(':')
}
async function load(path: string) {
  const before = await stamp(path)
  const data = result.parse(JSON.parse((await read(path)).toString('utf8')))
  const names: Shots = new Map()
  data.rounds.forEach((item, r) => {
    if (item.index !== r) return
    item.captures.forEach((capture, s) =>
      capture.frames.forEach((frame, f) => {
        if (frame.image !== shotName(r, s, f)) {
          // An incremental run may reference its exact accepted parent. Resolve
          // only a validated, same-position ancestor, never an arbitrary path.
          if (item.parent === undefined || item.parent >= r) return
          const parent = data.rounds[item.parent]
          const route = parent?.captures[s]
          if (
            parent?.decision !== 'accepted' ||
            route?.scenario !== capture.scenario ||
            route.frames[f]?.step !== frame.step ||
            route.frames[f].image !== frame.image
          )
            return
          const original = names.get(shotName(item.parent, s, f))
          if (original === frame.image) names.set(shotName(r, s, f), original)
          return
        }
        names.set(frame.image, frame.image)
        const target = item.visual?.previewFrame
        const proof = item.visual?.buttonProof
        if (proof && target?.scene === s && target.step === f)
          buttonPoses.forEach((pose, i) => names.set(buttonImage(frame.image, pose), proof.hashes[i]))
      }),
    )
  })
  const extra = await stageShots(dirname(path), data, names)
  if (before === (await stamp(path))) lastShots = { path, stamp: before, names }
  return { data, names, extra }
}
async function shots(path: string) {
  const cached = lastShots
  if (cached?.path === path && cached.stamp === (await stamp(path))) return cached.names
  return (await load(path)).names
}

/** Main process only: never return the raw edit history to the renderer. */
export async function branchFiles(output: string) {
  const run = await checked(output, 'run.json')
  const config = await artifact(output, 'config')
  if (!run) throw Error('未找到完整的试改记录。')
  return { config, project: await read(config), run: await read(run) }
}

/** A missing or incomplete optional design review must not hide replay evidence. */
export async function readConcept(output: string) {
  async function attempt(name: string) {
    const path = await checked(output, name)
    if (!path) return
    try {
      return concept.parse(JSON.parse((await read(path)).toString('utf8')))
    } catch {
      return undefined
    }
  }
  const latest = await attempt('concept.json')
  if (latest?.image || latest?.accepted) return latest
  const first = await attempt('concept-first.json')
  if (!latest && !first) {
    // A continuation copies only the reference image and its design notes.
    // Never use a user-selected path as the renderer preview.
    const path = await checked(output, files.config)
    if (path)
      try {
        const { style } = z
          .object({
            style: z.object({
              reference: text.regex(/^reference\.(?:png|jpe?g|webp)$/i),
              blueprint: z.object({ frame: z.object({ scenario: text.max(120), step: text.max(120) }) }),
            }),
          })
          .parse(JSON.parse((await read(path)).toString('utf8')))
        if (await checked(output, style.reference))
          return {
            provider: '',
            model: '',
            prompt: '',
            negatives: [],
            checks: [],
            accepted: true,
            image: style.reference,
            frame: style.blueprint.frame,
            reason: '沿用上一版的设计稿和制作清单。实际效果以本次游戏回放为准。',
          }
      } catch {
        /* Old or incomplete projects can still display real frames. */
      }
  }
  if (!first?.image || first.accepted) return latest
  return {
    ...first,
    reason:
      '首稿未采纳：' +
      (first.negatives.join('；') || first.reason) +
      (latest ? '。修正稿：' + latest.reason : '。尚无修正结果。'),
  }
}

/** A design may be rejected and still available for inspection. Never follow arbitrary paths. */
export async function conceptPreview(output: string): Promise<string | null> {
  const name = (await readConcept(output))?.image
  if (!name) return null
  const path = await checked(output, name)
  if (!path) return null
  try {
    const bytes = await read(path)
    if (bytes.length < 12) return null
    const png =
      /\.png$/i.test(name) &&
      bytes.subarray(0, 8).equals(signature) &&
      bytes.toString('latin1', 12, 16) === 'IHDR'
    const jpeg = /\.jpe?g$/i.test(name) && bytes.toString('hex', 0, 3) === 'ffd8ff'
    const webp =
      /\.webp$/i.test(name) &&
      bytes.toString('latin1', 0, 4) === 'RIFF' &&
      bytes.toString('latin1', 8, 12) === 'WEBP' &&
      bytes.readUInt32LE(4) + 8 === bytes.length
    const mime = png ? 'png' : jpeg ? 'jpeg' : webp ? 'webp' : null
    return mime ? 'data:image/' + mime + ';base64,' + bytes.toString('base64') : null
  } catch {
    return null
  }
}

async function loadPatch(output: string) {
  const bytes = await read(await artifact(output, 'patch'), 2 * 1024 * 1024)
  try {
    return parseRetained(bytes.toString('utf8'))
  } catch {
    // Parser errors may contain source code. Never echo them into a log or IPC exception.
    throw new Error('补丁过长或格式不受支持，请查看完整补丁')
  }
}

export async function readPatch(output: string): Promise<PatchPreview> {
  return previewPatch(await loadPatch(output))
}

export async function summary(output: string): Promise<Summary> {
  const data: Summary = {
    has_folder: !!(await checked(output, '', true)),
    has_report: !!(await checked(output, files.report)),
    has_config: !!(await checked(output, files.config)),
    has_play: !!(await checked(output, files.play, true)) || !!(await checked(output, 'play.snapshot.json')),
    has_patch: !!(await checked(output, files.patch)),
    has_start: !!(await checked(output, 'start.png')),
    error: '',
    reason: '',
    best: 0,
    style: {},
    rounds: [],
  }
  if (data.has_start) {
    const intro = await checked(output, 'discovery.json')
    if (intro)
      try {
        const { state_fields } = z
          .object({ state_fields: z.array(text.max(120)).max(24) })
          .parse(JSON.parse((await read(intro, 1_000_000)).toString('utf8')))
        if (state_fields.length) data.signals = state_fields
      } catch {
        /* Optional on older captures. Never send raw state with discovery. */
      }
  }
  const recipe = await checked(output, files.config)
  if (recipe) {
    try {
      const {
        scenarios,
        editable,
        patience,
        notebook,
        style: design,
      } = z
        .object({
          notebook: z.object({ preferences: text.max(2000), locked: z.boolean().optional() }).optional(),
          style: z.object({ reference: text.nullish() }).optional(),
          scenarios: z.array(
            z.object({
              steps: z.array(
                z.object({
                  key: text.nullish(),
                  click: text.nullish(),
                  point: z.array(z.number()).nullish(),
                }),
              ),
            }),
          ),
          editable: z.array(changedPath).max(64),
          patience: z.int().positive(),
        })
        .parse(JSON.parse((await read(recipe)).toString('utf8')))
      data.preferences = notebook?.preferences
      data.hasReference = !!design?.reference
      data.locked = notebook?.locked
      const steps = scenarios.flatMap((s) => s.steps)
      data.coverage = {
        scenes: scenarios.length,
        steps: steps.length,
        editable,
        patience,
        clicks: steps.filter((s) => s.click || s.point).length,
        keys: steps.filter((s) => s.key && !/^(Shift\+)?Tab$/i.test(s.key)).length,
        focus: steps.filter((s) => s.key && /^(Shift\+)?Tab$/i.test(s.key)).length,
      }
    } catch {
      /* Historical results can be viewed without their configuration. */
    }
  }
  const design = await readConcept(output)
  if (design) {
    const { accepted, reason, provider, model, image } = design
    const hasImage = !!image && !!(await checked(output, image))
    data.concept = {
      accepted,
      reason,
      provider,
      model,
      hasImage,
      ...(design.frame && { frame: design.frame }),
    }
  }
  const path = (await checked(output, 'run.json')) ?? (await checked(output, files.config))
  if (path) {
    try {
      const { data: record, extra } = await load(path)
      const { style, reason, best, rounds, changes, artwork, engine, stages, pending, measured } = record
      if (artwork && (await checked(output, 'play/' + artwork))) data.artwork = artwork
      // v0.3 jobs predate counters. An unusable patch must not hide the actual replay.
      data.changes = changes
      if (!changes && data.has_patch) {
        data.changes = (await loadPatch(output).catch(() => undefined))?.changes
      } else if (!changes && rounds.length && !rounds.some((r) => r.decision === 'accepted')) {
        data.changes = { files: [], added: 0, removed: 0 }
      }
      const previews = rounds.map(preview)
      const coverage = new Set(
        rounds.filter((r) => r.captures.length).map((r) => JSON.stringify(r.captures.map((c) => c.scenario))),
      )
      if (coverage.size > 1) {
        for (const item of previews)
          if (item.decision === 'rejected') item.forkBlock = '跨阶段回放场景不同，无法用同一基线重建'
      }
      // Supplement display only, not the original evidence or branch eligibility.
      for (const [index, captures] of extra)
        for (const c of captures)
          previews[index].captures.push({ scenario: c.scenario, steps: c.frames.map((f) => f.step) })
      const targets = record.criteria?.targets
      const readings =
        measured && targets && targets.length === measured.retained.length
          ? {
              ...measured,
              retained: measured.retained.map((row, i) => ({ ...row, scenario: targets[i].scenario })),
            }
          : measured
      return { ...data, style, reason, best, engine, stages, pending, measured: readings, rounds: previews }
    } catch {
      data.error = '暂时无法读取结果，文件可能未写完、已损坏或过大。'
    }
  }
  return data
}

async function replayFrame(output: string, roundIndex: number, sceneIndex: number, stepIndex: number) {
  const indices = [roundIndex, sceneIndex, stepIndex]
  const start = roundIndex === -1 && sceneIndex === 0 && stepIndex === 0
  if (!start && !indices.every((i) => Number.isSafeInteger(i) && i >= 0)) throw new Error('无效的画面索引')
  let name = 'start.png'
  if (!start) {
    const path = await checked(output, 'run.json')
    if (!path) throw new Error('尚无回放记录')
    const recorded = (await shots(path)).get(shotName(roundIndex, sceneIndex, stepIndex))
    if (!recorded) throw new Error('回放画面与记录不一致')
    name = recorded
  }
  const image = await checked(output, name)
  if (image) {
    const bytes = await read(image)
    if (bytes.subarray(0, signature.length).equals(signature)) return { image, bytes }
  }
  throw new Error('画面缺失或不是可用的 PNG')
}
export async function framePath(...args: Parameters<typeof replayFrame>) {
  return (await replayFrame(...args)).image
}
export async function frame(...args: Parameters<typeof replayFrame>) {
  return 'data:image/png;base64,' + (await replayFrame(...args)).bytes.toString('base64')
}

/** Fixed pose names and recorded content hashes only: a manifest or renderer
 * cannot supply a path, even if another version has the same control. */
export async function buttonFrames(output: string, version: number, scene: number, step: number) {
  if (![version, scene, step].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw Error('无效的按钮画面索引')
  const run = await checked(output, 'run.json')
  if (!run) throw Error('尚无回放记录')
  const names = await shots(run)
  return Promise.all(
    buttonPoses.map(async (pose) => {
      const name = buttonImage(shotName(version, scene, step), pose)
      const id = names.get(name)
      const path = id && (await checked(output, name))
      if (!path) throw Error('没有这次按钮的抽测画面')
      const bytes = await read(path, 2 * 1024 * 1024)
      if (
        !bytes.subarray(0, signature.length).equals(signature) ||
        createHash('sha256').update(bytes).digest('hex') !== id
      )
        throw Error('按钮画面与记录不一致')
      return 'data:image/png;base64,' + bytes.toString('base64')
    }),
  )
}
