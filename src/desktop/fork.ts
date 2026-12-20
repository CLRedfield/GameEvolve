import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { adapter, replayAll } from '../adapters/index.js'
import { CaptureSchema } from '../browser/index.js'
import { designFrame, ProjectSchema, type DesignDraft, type Evidence } from '../core/contracts.js'
import { changedPath, retainedChanges } from '../core/changes.js'
import { patch, type Sources } from '../core/edits.js'
import { checkoutDigest, digest, loadIndex, objectFile, type Version } from '../storage/versions.js'
import { inside, plainPath, type Layout } from '../storage/layout.js'
import { deliveryPlan, type Delivery } from '../storage/delivery.js'
import { CriteriaSchema, measurements, validateCriteria } from '../core/criteria.js'
import { interactionErrors } from '../core/interaction.js'
import { pairedScenes } from '../core/history.js'
import { evaluate, key, regression, verifyRepeat } from '../core/review.js'
import { summarizeQuality } from '../core/quality.js'
import { save, saveRun } from '../core/session.js'
import {
  agentFileLimit,
  copyReference,
  optionalEntry,
  restoreArtwork,
  Workspace,
  writeAtomic,
} from '../core/workspace.js'
import type { run } from '../engine.js'
import { writeReport } from '../report/html.js'
import { branchFiles } from '../report/results.js'
import type { Job } from './shared.js'

const archiveSchema = z.object({
  source_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  wholeFiles: z.boolean().optional(),
  pairedRandom: z.boolean().optional(),
  visualScope: z.enum(['small', 'balanced', 'large']).default('small'),
  initial_style: ProjectSchema.shape.style,
  criteria: CriteriaSchema.optional(),
  rounds: z
    .array(
      z.object({
        parent: z.int().min(0).max(20).optional(),
        index: z.int().min(0).max(20),
        decision: z.enum(['baseline', 'accepted', 'rejected']),
        edits: z.array(z.object({ path: changedPath, before: z.string(), after: z.string() })).max(32),
        errors: z.array(z.string()),
        issues: z.array(z.object({ kind: z.string() })),
        captures: z.array(CaptureSchema).max(20),
        refinement: z.string(),
        hypothesis: z.string(),
      }),
    )
    .min(2)
    .max(21),
})

function seal(files: Awaited<ReturnType<typeof branchFiles>>) {
  return createHash('sha256').update(files.project).update('\0').update(files.run).digest('hex')
}

// New tasks bind both edit history and verification rules to the desktop record.
// Older unsealed experiments still have to match the original source and permissions.
export async function archiveDigest(output: string) {
  return seal(await branchFiles(output))
}

/** Older isolated jobs can have a complete sealed archive but no delivery
 * receipt (e.g. continuation after a network outage). Rebuild the accepted
 * bytes from that archive; a mutable play/ directory is never authority. */
async function archivedVersion(paths: Layout, job: Job): Promise<Version> {
  const files = await branchFiles(job.output)
  if (!job.archiveDigest || job.archiveDigest !== seal(files))
    throw Error('验收记录有变化，无法确认原工程对应关系。')
  const archive = archiveSchema
    .extend({ artwork: z.string().optional(), best: z.int() })
    .parse(JSON.parse(files.run.toString('utf8')))
  const project = ProjectSchema.parse(JSON.parse(files.project.toString('utf8')))
  const before = await loadIndex(job.output, 'input'),
    after = await loadIndex(job.output, 'play')
  if (digest(before) !== job.frozen?.digest || archive.source_sha256 !== job.frozen.digest)
    throw Error('版本的原始快照校验失败。')
  const expected = new Map(before)
  const text: Sources = Object.create(null)
  let best = 0
  for (const r of archive.rounds) {
    if (r.decision !== 'accepted') continue
    if (r.parent !== undefined && r.parent !== best) throw Error('采纳记录不连续。')
    for (const edit of r.edits) {
      const id = before.get(edit.path)
      if (!id || !project.editable.includes(edit.path)) throw Error('旧版改动不在已验证的源码范围内。')
      if (Object.hasOwn(text, edit.path)) continue
      const file = plainPath(objectFile(paths, id))
      const info = await lstat(file)
      if (!info.isFile() || info.nlink !== 1 || info.size > agentFileLimit) throw Error('待校验文件无效。')
      const bytes = await readFile(file)
      if (createHash('sha256').update(bytes).digest('hex') !== id) throw Error('输入恢复点已改变。')
      text[edit.path] = bytes.toString('utf8')
    }
    Object.assign(text, patch(text, r.edits, !!archive.wholeFiles))
    best = r.index
  }
  for (const [name, content] of Object.entries(text))
    expected.set(name, createHash('sha256').update(content).digest('hex'))
  if (archive.artwork && !before.has(archive.artwork)) {
    const id = after.get(archive.artwork)
    if (
      !id ||
      archive.artwork !== 'ge-art-' + id + '.webp' ||
      !Object.values(text).some((v) => v.includes(archive.artwork!))
    )
      throw Error('无法确认原画的来源。')
    expected.set(archive.artwork, id)
  }
  if (best !== archive.best || !isDeepStrictEqual(expected, after))
    throw Error('验收版本与文件索引不一致，已停止采纳。')
  return { before, after }
}

export async function adoptionPlan(paths: Layout, jobs: Job[], tip: Job, version?: Version) {
  const layers: Version[] = []
  const seen = new Set<string>()
  const byId = new Map(jobs.map((j) => [j.id, j]))
  const mismatch = '无法确认这个版本和原工程的对应关系，请导出副本。'
  let base: Delivery | undefined
  let job: Job = tip
  let input: string | undefined
  while (true) {
    if (
      !tip.originalSite ||
      job.threadId !== tip.threadId ||
      job.originalSite !== tip.originalSite ||
      !job.frozen ||
      !inside(paths.runs, job.output) ||
      job.forkRound ||
      seen.has(job.id)
    )
      throw Error(mismatch)
    seen.add(job.id)
    if (job.delivery && !job.delivery.blocked) {
      if (input && job.delivery.digest !== input) throw Error(mismatch)
      base = job.delivery
      break
    }
    if (job !== tip && ['failed', 'stopped'].includes(job.status)) {
      if (!job.checkpoint || job.delivery || job.changes?.files.length !== 0 || input !== job.frozen.digest)
        throw Error(mismatch)
    } else {
      if (!(job === tip && version) && (!['passed', 'partial'].includes(job.status) || !job.checkpoint))
        throw Error(mismatch)
      const pair = job === tip && version ? version : await archivedVersion(paths, job)
      if ((input && checkoutDigest(pair.after) !== input) || digest(pair.before) !== job.frozen.digest)
        throw Error(mismatch)
      layers.push(pair)
      input = job.frozen.digest
    }
    if (job.task.site === tip.originalSite && job.frozen.site) break
    const parent = job.parent && byId.get(job.parent)
    if (!parent || job.task.site !== join(parent.output, 'play')) throw Error(mismatch)
    job = parent
  }
  for (const layer of layers.reverse()) base = deliveryPlan(layer.before, layer.after, base)
  if (!base) throw Error(mismatch)
  return base
}

/** A rejected visual pass can be offered as an editor overlay, never as a
 * retained version. Only use the immediate parent and the exact same base. */
export async function repairDraft(
  source: Job,
  input: string,
  paths?: Layout,
): Promise<DesignDraft | undefined> {
  if (source.status !== 'partial' || !source.archiveDigest || !source.checkpoint || !input) return
  const files = await branchFiles(source.output)
  if (source.archiveDigest !== seal(files)) return
  const data = JSON.parse(files.run.toString('utf8'))
  if (data.status !== 'partial') return
  const parsed = archiveSchema.safeParse(data)
  if (!parsed.success) return
  const last = parsed.data.rounds.at(-1)!
  const raw = data.rounds.at(-1)
  if (
    last.decision !== 'rejected' ||
    last.parent !== data.best ||
    raw.gate !== 'review' ||
    raw.prototype ||
    last.errors.length ||
    !last.edits.length
  )
    return
  const { scene, step } = raw.visual?.previewFrame ?? {}
  const capture = last.captures[scene]
  const frame = capture?.frames[step]
  const repairs = z
    .array(z.string().min(1).max(1500))
    .min(1)
    .max(8)
    .safeParse(raw.visual?.designCheck?.repairs)
  if (!frame || !repairs.success) return
  const project = ProjectSchema.parse(JSON.parse(files.project.toString('utf8')))
  if (!project.style.reference || last.edits.some((e) => !project.editable.includes(e.path))) return
  if (data.best === 0 && !data.rounds.some((r: { decision: string }) => r.decision === 'accepted')) {
    if (input !== parsed.data.source_sha256) return
  } else if (!paths || checkoutDigest((await archivedVersion(paths, source)).after) !== input) return
  return {
    frame: { scenario: capture.scenario, step: frame.step },
    scope: parsed.data.visualScope,
    artwork: project.style.artwork,
    repairs: repairs.data,
    edits: last.edits,
  }
}

/** A failed review never authorizes a fork or a write. A normal resume may
 * resubmit the last pending candidate to the full, current acceptance gate. */
export async function pendingReview(source: Job) {
  if (source.status !== 'failed' || !source.archiveDigest || !source.checkpoint) return
  const files = await branchFiles(source.output)
  if (seal(files) !== source.archiveDigest) return
  const data = JSON.parse(files.run.toString('utf8'))
  const pending = z
    .object({
      decision: z.literal('rejected'),
      gate: z.literal('review'),
      parent: z.int(),
      visual: z.object({
        pendingDesign: z.object({ reference: z.string().regex(/^[a-f0-9]{64}$/), frame: designFrame }),
      }),
      edits: z
        .array(z.object({ path: changedPath, before: z.string(), after: z.string() }))
        .min(1)
        .max(32),
      hypothesis: z.string(),
      refinement: z.string(),
    })
    .safeParse(data.rounds?.at(-1))
  if (!pending.success || pending.data.parent !== data.best || data.status !== 'failed') return
  const { edits, hypothesis, refinement, visual } = pending.data
  return {
    ...visual.pendingDesign,
    proposal: { edits, hypothesis, refinement },
    scope: data.visualScope,
    artwork: data.style?.artwork,
  }
}

async function plan(source: Job, index: number, output: string, signal: AbortSignal) {
  const files = await branchFiles(source.output)
  if (source.archiveDigest && seal(files) !== source.archiveDigest)
    throw Error('原任务的试改记录或配置已更改，不能重建该候选。')
  const archive = archiveSchema.parse(JSON.parse(files.run.toString('utf8')))
  const project = ProjectSchema.parse(JSON.parse(files.project.toString('utf8')))
  const { rounds, visualScope, criteria } = archive
  if (criteria) {
    if (!source.archiveDigest) throw Error('原任务缺少验收记录签名，不能重建定向试改。')
    validateCriteria(criteria, project)
  }
  const target = rounds[index]
  if (
    !target ||
    target.decision !== 'rejected' ||
    rounds[0].decision !== 'baseline' ||
    rounds.some((r, n) => r.index !== n || (n > 0 && r.decision === 'baseline'))
  )
    throw Error('请选择已撤回的候选。')
  if (
    target.parent !== undefined &&
    (target.parent >= index || rounds[target.parent].decision === 'rejected')
  )
    throw Error('候选的基准版本无效。')
  const layers = rounds
    .slice(1, target.parent === undefined ? index : target.parent + 1)
    .filter((r) => r.decision === 'accepted')
    .concat(target)
  if (layers.some((r) => !r.edits.length || r.errors.length || r.issues.some((i) => i.kind === 'answer')))
    throw Error('该候选没有有效编辑，或包含回放、辨识错误。')

  if (
    [rounds[0], ...layers].some(
      (r) =>
        r.captures.length !== project.scenarios.length ||
        r.captures.some((c, i) => c.scenario !== project.scenarios[i].id),
    )
  )
    throw Error('历史阶段与当前项目的场景集合不一致。')
  // Never take authorization from a generated edit path or the renderer.
  const task = { ...source.task }
  if (source.frozen?.site) task.site = join(source.output, 'input')
  if (source.frozen?.config) task.config = join(source.output, 'seed', 'project.json')
  let allowed =
    task.edit ??
    (source.archiveDigest && !task.config && task.access === 'auto' ? project.editable : undefined)
  project.memory = []
  if (task.config) {
    const stat = await lstat(task.config)
    if (!stat.isFile() || stat.nlink !== 1 || relative(task.config, await realpath(task.config)))
      throw Error('原配置不再是独立的常规文件。')
    const previous = ProjectSchema.parse(
      JSON.parse((await readFile(task.config, 'utf8')).replace(/^\uFEFF/, '')),
    )
    allowed = source.archiveDigest && task.access === 'auto' ? [...project.editable] : [...previous.editable]
    if (
      visualScope === 'large' &&
      task.entryGrant &&
      !allowed.includes(task.entryGrant) &&
      task.entryGrant === optionalEntry(previous)
    )
      allowed.push(task.entryGrant)
    project.memory = previous.memory
  }
  const grant = task.skillOptions?.['mini-game-design']?.scope
  const granted =
    source.archiveDigest || grant === 'large' || (grant === 'balanced' && visualScope !== 'large')
  const ws = await Workspace.create(
    task.site,
    output,
    allowed,
    task.entry,
    signal,
    source.archiveDigest && archive.wholeFiles ? 'balanced' : granted ? visualScope : 'small',
  )
  if (!isDeepStrictEqual(ws.editable, project.editable)) throw Error('原任务的可编辑文件范围已改变。')
  await ws.snapshot()
  if (ws.digest !== archive.source_sha256) throw Error('输入文件已变化，不能还原当时的候选。')

  // Keep only style decisions up to this point; never import a later accepted branch.
  project.style = archive.initial_style
  if (project.notebook)
    project.style.refinements = project.style.refinements.filter((v) => !v.startsWith('玩家反馈：'))
  if (project.style.artwork && !(await restoreArtwork(ws, source.output, project.style.artwork)))
    throw Error('原任务的配套插画缺失。')
  for (const layer of layers.slice(0, -1)) {
    if (criteria?.visual === false || !layer.refinement.trim()) continue
    project.style.refinements.push(layer.refinement)
    project.style.version = (project.style.version ?? 1) + 1
  }
  if (project.style.reference)
    project.style.reference = await copyReference(files.config, project.style.reference, output)
  const original = evaluate(project, rounds[0].captures, undefined, criteria)
  if (rounds[0].errors.length || original.errors.length) throw Error('原任务缺少有效基线。')
  let before = original
  for (const layer of layers) {
    const after = evaluate(project, layer.captures, original, criteria)
    const error =
      regression(before, after) ?? interactionErrors(original.captures, after.captures, project, criteria)[0]
    if (error) throw Error('历史回放不能用作分支：' + error)
    before = after
  }
  if (before.issues.some((i) => i.kind.startsWith('target:'))) throw Error('该候选未通过预先指定的验收目标。')
  return {
    ws,
    project,
    target,
    original,
    criteria,
    pairedRandom: archive.pairedRandom,
    recorded: before,
    edits: layers.map((r) => r.edits),
  }
}

/** A manual choice is an offline, independently replayed starting point, never a model pass. */
export function branchRun(source: Job, index: number): typeof run {
  return async (task, output, root, signal, log, hooks) => {
    log('本地重建第 ' + index + ' 轮 · 核对源文件、编辑范围与回放记录')
    const { ws, project, target, original, criteria, pairedRandom, recorded, edits } = await plan(
      source,
      index,
      output,
      signal,
    )
    // Offline verification needs the full workspace, not the model's narrower edit context.
    const files = await ws.read(agentFileLimit)
    const browser = adapter(ws, task, false, signal, true, log)
    const scenarios = pairedRandom ? pairedScenes(project.scenarios) : project.scenarios
    async function replay(site: string, label: string, baseline?: Evidence) {
      const captures = await replayAll(browser, site, scenarios, output, label, signal)
      const data = evaluate(project, captures, baseline ?? original, criteria)
      const error =
        (baseline ? regression(baseline, data) : verifyRepeat(original, data)[0]) ??
        (baseline && regression(recorded, data)) ??
        interactionErrors((baseline ?? original).captures, data.captures, project, criteria)[0]
      if (error) throw Error('未创建可续跑分支：' + error)
      return data
    }
    let baseline: Evidence
    let candidate: Evidence | undefined
    try {
      log('在隔离副本中回放原版，核对操作入口')
      baseline = await replay(ws.root, 'round-0')
      await ws.trial(edits, async (site) => {
        log('回放手选候选，复核状态、操作入口和原有检查项')
        candidate = await replay(site, 'round-1', baseline)
        const repeat = await replay(site, 'round-1-repeat', baseline)
        const error = verifyRepeat(candidate, repeat)[0]
        if (error) throw Error(error)
        await save(join(output, 'evidence', 'round-1-repeat', 'check.json'), repeat)
        return true
      })
    } finally {
      await browser.close()
    }
    if (!candidate) throw Error('未完成候选复测。')
    signal.throwIfAborted()
    const current = await ws.read()
    const { changes, patch } = retainedChanges(files, current)
    const { artwork } = project.style
    const reason =
      '已从第 ' + index + ' 轮创建独立分支。仅完成本地复测，未通过自动美术验收。可继续输入改进要求。'
    const round = (data: Evidence, n: number) => ({
      ...data,
      issues: data.issues.map((i) => ({ ...i, id: key(i) })),
      index: n,
      decision: n ? 'manual' : 'baseline',
      reason: n ? reason : '原任务的输入版本',
      hypothesis: n ? target.hypothesis : '分支对照',
      edits: [],
    })
    const entry = project.scenarios[0].path.replace(/^\//, '')
    const path = entry.split(/[?#]/)[0]
    const quality = summarizeQuality(ws.info, project, criteria, baseline, candidate)
    const report = {
      quality,
      mode: 'local',
      engine: ws.info.engine,
      status: 'partial',
      reason,
      project: project.name,
      style: project.style,
      artwork:
        artwork && Object.values(current).some((value) => value.includes(artwork)) ? artwork : undefined,
      goal: project.goal,
      changes,
      source_sha256: ws.digest,
      criteria,
      measured: criteria?.targets.length
        ? {
            baseline: measurements(criteria, baseline.captures),
            retained: measurements(criteria, candidate.captures),
          }
        : undefined,
      best: 1,
      play: 'play/' + (!path || path.endsWith('/') ? path + 'index.html' : path) + entry.slice(path.length),
      fork: { parent: source.id, round: index },
      limitations: ['人工选择，未重新盲评、录制视频或核对未回放路径。'],
      rounds: [round(baseline, 0), round(candidate, 1)],
    }
    await save(join(output, 'project.json'), project)
    await writeAtomic(join(output, 'changes.patch'), patch)
    await saveRun(output, report)
    await writeReport(join(root, 'resources'), output, report)
    hooks?.changes?.(changes, current, ws.digest)
    if (quality) hooks?.quality?.(quality)
    hooks?.checkpoint?.(true)
    hooks?.outcome?.(reason)
    return 'partial'
  }
}
