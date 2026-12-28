import { Browser } from '../browser/index.js'
import { session } from '../storage/runtime.js'
import { RegressionIndex } from './regression.js'
import { checkChallenge, EvidenceGap } from '../agent/product.js'
import type { Challenge } from '../agent/production-schema.js'
import { isDeepStrictEqual } from 'node:util'
import { availableParallelism, freemem } from 'node:os'
import { journeyStats } from './timeline.js'
import { visualChoice, winner } from './competition.js'
import { pendingTitles, settle } from '../agent/objectives.js'
import { replayContract, retainedCriteria, type StageProof } from '../agent/production.js'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buttonImage, buttonPoses } from '../browser/contracts.js'
import { type GameAdapter, replayAll } from '../adapters/index.js'
import type { Dependencies, Evidence, FailureGate, Project, Proposal, Status } from './contracts.js'
import { InvalidEdit, patch as applyEdits, type Sources } from './edits.js'
import { retainedChanges } from './changes.js'
import { applyGuidance, type ArtDirector } from './art.js'
import { suggestions } from './planner.js'
import { summarizeQuality } from './quality.js'
import { trialEvents } from '../agent/experience.js'
import { CriteriaSchema, measurements, validateCriteria, type Criteria } from './criteria.js'
import { Journey, fingerprint, pairedScenes, proposalHistory, round } from './history.js'
import { blindEvidence, decide, evaluate, key, regression, verifyRepeat } from './review.js'
import { Workspace, writeAtomic } from './workspace.js'
import { interactionErrors, layoutChanged } from './interaction.js'

export const save = (file: string, data: unknown) => writeAtomic(file, JSON.stringify(data, null, 2) + '\n')
// Large, repeated frame inventories belong in compact, machine-readable archives.
// Keep project.json and small human-editable files formatted for hand editing.
export const saveRun = (directory: string, data: unknown) =>
  writeAtomic(join(directory, 'run.json'), JSON.stringify(data) + '\n')

function describeScan(checks: number, issues: Evidence['issues']) {
  if (!checks && !issues.length)
    return '我打开了游戏，但没有识别到能直接检查的按钮。画布里的按钮需要指定操作和预期结果，才能验证它是否正常。'
  if (!issues.length)
    return (
      '我检查了首屏的 ' +
      checks +
      ' 个操作区域，没有发现过小、越界或被遮挡的问题。这次只看了首屏，没有实际点击或修改游戏。'
    )
  const notes = issues.slice(0, 4).map((i) => {
    const label = i.probe.replace(/^\d+ · /, '')
    const detail = i.message.startsWith(i.probe + ' · ') ? i.message.slice(i.probe.length + 3) : i.message
    if (i.kind === 'size') {
      const [width, height] = i.actual.split('×').map(Number)
      const target = i.target.match(/[\d.]+/)?.[0]
      if (target && width && height) {
        const side = width === height ? '边长' : width < height ? '宽度' : '高度'
        return (
          '「' +
          label +
          '」的点击区域' +
          side +
          '只有 ' +
          Math.min(width, height) +
          ' px，建议至少留出 ' +
          target +
          ' px。'
        )
      }
    }
    return (label ? '「' + label + '」' : '') + detail + '。'
  })
  if (issues.length === 1) return notes[0] + '\n\n这次只检查了首屏，没有修改游戏。'
  return (
    '我在首屏发现了 ' +
    issues.length +
    ' 个问题：\n\n' +
    notes.map((n) => '- ' + n).join('\n') +
    '\n\n这次没有修改游戏。' +
    (issues.length > 4 ? '完整列表在「实机对照」里。' : '')
  )
}

export class Session {
  private proofs = new WeakMap<Evidence, StageProof>()
  private acceptedProof?: StageProof
  private publishedProof?: StageProof
  replanning?: string
  evidenceGap?: string
  get feedback() {
    return this.rounds.slice(-4).map((r) => ({
      hypothesis: r.hypothesis,
      decision: r.decision,
      gate: r.gate,
      reason: r.reason,
      stateConflicts: r.stateConflicts,
      issues: r.issues.slice(0, 4).map((i) => i.message),
    }))
  }
  private best = 0
  get retained() {
    return this.retainedRecipe()
  }
  get used() {
    return Math.max(0, this.rounds.length - 1)
  }
  private get offset() {
    return this.journey.used
  }
  private get stage() {
    return this.journey.stages.length + 1
  }
  private readonly criteria?: Criteria
  private readonly concurrent: boolean
  private readonly workers: number
  private reusable?: RegressionIndex
  private untouched: number[] = []
  private readonly repeats = new WeakMap<Evidence['captures'], Evidence['captures']>()
  private get cacheable() {
    return (
      !!this.deps.productionStage &&
      !this.visual &&
      this.browser instanceof Browser &&
      !this.project.max_p95_ms &&
      !this.criteria?.targets.some((t) => ['response_ms', 'p95'].includes(t.metric))
    )
  }
  private readonly prototypes = new Set<string>()
  private get visual() {
    return !!this.deps.model && this.criteria?.visual !== false
  }
  private get pairRandom() {
    return (
      this.visual &&
      !this.directed &&
      this.ws.info.engine === 'web' &&
      this.project.scenarios.some((s) => !s.seed)
    )
  }
  // User-led art direction changes only the subjective decision. Existing
  // assertions, blind reading questions and the independent replay still run.
  private get preview() {
    return (
      this.visual &&
      !this.directed &&
      !!this.project.max_rounds &&
      this.deps.visualReview === 'preview' &&
      this.deps.policy?.writeMode !== 'direct'
    )
  }
  private targetFailures(evidence: Evidence) {
    return evidence.issues.filter((i) => i.kind.startsWith('target:')).length
  }
  // Existing unrelated defects still count in the report and must not get
  // worse. They are not instructions to redesign a page during a logic fix.
  private get directed() {
    return (this.deps.objective ?? this.criteria)?.visual === false
  }
  private finished(best: Evidence, success: string) {
    if (this.replanning) return this.checkpoint('partial', this.replanning)
    if (!best.issues.length && !this.initialDesign)
      return this.checkpoint(
        'passed',
        this.preview && this.best ? '改动已在副本中复测。画面风格由你判断，未做自动美术盲评。' : success,
      )
    if (this.directed && !this.targetFailures(best))
      return this.checkpoint(
        'partial',
        '专项指标已达标。另有 ' + best.issues.length + ' 项既有问题，不超范围处理',
      )
  }
  private get expired() {
    return performance.now() >= this.deadline + (this.deps.controller?.waitMs ?? 0)
  }
  private get initialDesign() {
    if (!this.visual || this.directed) return
    const scope = this.deps.profile?.visualScope
    if (this.preview && this.best === 0) return scope === 'large' ? 'large' : 'balanced'
    if (
      this.best === 0 &&
      (this.deps.method || this.journey.best === 0) &&
      this.project.max_rounds &&
      (scope === 'large' || scope === 'balanced')
    )
      return scope
  }
  private referenceHash: string | null = null
  private baselineNote = '两次回放的状态快照与规则检查结果一致'
  private readonly rounds: ReturnType<typeof round>[] = []
  private readonly limits: string[]
  private readonly rejected: NonNullable<Project['memory']>

  constructor(
    private readonly project: Project,
    private readonly ws: Workspace,
    original: Sources,
    private readonly browser: Pick<GameAdapter, 'replay' | 'replayBatch' | 'buttonStates'>,
    private readonly deps: Dependencies,
    private readonly deadline: number,
    video: boolean,
    private readonly art: ArtDirector,
    private readonly journey = new Journey(),
    private readonly title = project.goal,
  ) {
    for (const [path, value] of Object.entries(original)) this.journey.original[path] ??= value
    this.journey.initialStyle ??= structuredClone(project.style)
    const contract = deps.criteria ?? replayContract(project, deps.agreement)
    if (contract) {
      this.criteria = CriteriaSchema.parse(contract)
      validateCriteria(this.criteria, project)
    }
    this.rejected = [...(project.memory ?? [])]
    // Never let another replay compete with a timing check, audible game
    // or a large recorder. Use the same mode for both sides of a comparison.
    this.concurrent =
      this.ws.info.engine === 'web' &&
      project.scenarios.length > 1 &&
      !project.max_p95_ms &&
      !this.criteria?.targets.some((t) => t.metric === 'p95' || t.metric === 'response_ms') &&
      project.scenarios.every((s) => s.muted && s.width * s.height <= 1920 * 1080) &&
      availableParallelism() >= (video ? 8 : 4) &&
      freemem() >= ((deps.policy?.reserveMB ?? 1024) + (video ? 3072 : 2048)) * 2 ** 20
    this.workers =
      deps.productionStage &&
      this.concurrent &&
      availableParallelism() >= 16 &&
      freemem() >= ((deps.policy?.reserveMB ?? 1024) + (video ? 6144 : 4096)) * 2 ** 20 &&
      project.scenarios.every((s) => s.width * s.height <= 1280 * 720)
        ? 4
        : 2
    this.limits = [
      '帧间隔包含截图开销，不代表目标设备性能。',
      this.preview
        ? '先看实机版：核对操作和约定指标。生成并拆解设计稿后，对照实机检查还原度，不做主观双盲评分。'
        : this.visual
          ? '独立评审仅看采样帧，不代替正常速度体验或玩家测试。'
          : deps.model
            ? '按预先约定的目标和现有规则验收，未做主观美术评审。仅代表已回放的场景和操作。'
            : '本地模式仅检查配置的规则，未评判主观美术。',
      this.ws.info.engine === 'unity'
        ? 'Unity PlayMode 在隔离副本运行；按钮与坐标使用 EventSystem，字号为 UI 设计单位，不代表真机触控。未录音、录像或测量硬件性能。'
        : video
          ? 'WebM 无音轨，未作听感判断。'
          : '未录制视频。',
    ]
    if (this.concurrent) this.limits.push('独立场景同时回放，帧间隔仅供参考，不用于性能验收。')
    if (this.pairRandom)
      this.limits.push('画面对照按路线固定 Math.random；不代表所有随机开局，试玩和导出不受影响。')
    if (project.scenarios.some((s) => !s.state))
      this.limits.push('部分场景未提供只读状态，无法核实内部结算。')
  }

  /** Keep the rubric fixed. Later rounds and resumed runs inherit only accepted style decisions. */
  private retainedRecipe(): Project {
    const recipe = structuredClone(this.project)
    if (this.acceptedProof) {
      recipe.production!.proofs.push(this.acceptedProof)
      recipe.editable = this.ws.retainedFiles
    }
    for (const r of this.rounds) {
      if (this.directed || r.decision !== 'accepted' || !r.refinement.trim()) continue
      recipe.style.refinements.push(r.refinement)
      recipe.style.version = (recipe.style.version ?? 1) + 1
    }
    recipe.memory = this.rejected.slice(-50)
    return recipe
  }

  private async checkpoint(status: Status, reason: string): Promise<Status> {
    const stage = this.deps.productionStage
    if (stage && status === 'passed' && !this.acceptedProof) {
      status = 'partial'
      reason = '本阶段尚无通过复测和逐项核对的版本。'
    }
    if (this.journey.stages.length && (!this.rounds.length || this.rounds[0].errors.length)) {
      // Never replace a verified project with an unusable next-stage baseline.
      this.deps.log('后续阶段未能建立基线，沿用上一阶段保存点：' + reason)
      this.deps.outcome?.('前序阶段已保留。后续目标未完成：' + reason)
      return 'partial'
    }
    const out = this.ws.output
    const recipe =
      stage && !this.acceptedProof
        ? { ...stage.previous, editable: this.project.editable }
        : this.retainedRecipe()
    if (stage && recipe.production) {
      const production = recipe.production
      const lessons = [...(production.lessons ?? [])]
      for (const r of this.rounds) {
        if (r.decision !== 'rejected' || !r.reason.trim()) continue
        const issue = r.reason.trim().slice(0, 700)
        if (!lessons.some((l) => l.stage === stage.id && l.issue === issue))
          lessons.push({ stage: stage.id, issue, revision: production.revision })
      }
      if (lessons.length) {
        production.lessons = lessons.slice(-32)
        this.project.production!.lessons = production.lessons
      }
    }
    const current = await this.ws.read()
    const { changes, patch } = retainedChanges(this.journey.original, current)
    const journal = this.journey
    const rounds = journal.rounds.concat(
      this.rounds.slice(journal.rounds.length ? 1 : 0).map((r) => ({ ...r, index: this.offset + r.index })),
    )
    const best = this.best ? this.offset + this.best : journal.best
    const stages = [
      ...journal.stages,
      {
        title: this.title,
        start: this.offset,
        end: this.offset + this.used,
        status,
        reason,
        criteria: this.criteria,
        method: this.deps.method,
      },
    ]
    const progress = this.deps.controller?.current.board
    const board = progress && settle(progress, status === 'passed' || !!this.acceptedProof)
    const pending = board ? pendingTitles(board) : []
    const incomplete = !!pending.length && status === 'passed'
    const overall = incomplete ? 'partial' : status
    const detail = incomplete ? reason + '，还有 ' + pending.length + ' 个目标待处理' : reason
    const { artwork } = recipe.style
    const entry = recipe.scenarios[0].path.replace(/^\//, '')
    const path = entry.split(/[?#]/)[0]
    const playable = (!path || path.endsWith('/') ? path + 'index.html' : path) + entry.slice(path.length)
    const final = this.rounds[this.best]
    const measured =
      this.criteria?.targets.length && final
        ? {
            baseline: measurements(this.criteria, this.rounds[0].captures),
            retained: measurements(this.criteria, final.captures),
          }
        : undefined
    const quality = final
      ? summarizeQuality(this.ws.info, recipe, this.criteria, this.rounds[0], final)
      : undefined
    const visualPreview =
      !!changes.files.length && rounds.some((r) => r.decision === 'accepted' && r.visual.manual === true)
    // Keep the project brief for future runs, but label this report with
    // the actual follow-up request, not the first task of the conversation.
    const goal = this.deps.controller?.current.goal || recipe.goal
    const data = {
      usage: session.getStore()?.meter?.snapshot(),
      visualPreview,
      ...(this.pairRandom && { pairedRandom: true }),
      quality,
      changes,
      engine: this.ws.info.engine,
      criteria: this.criteria,
      measured,
      skillOptions: this.deps.profile?.values,
      visualScope: this.deps.profile?.visualScope,
      wholeFiles: rounds.some((r) => r.edits.some((e) => !e.before)),
      board,
      production: recipe.production,
      project: recipe.name,
      goal,
      status: overall,
      reason: detail,
      stages,
      pending,
      mode: this.deps.model ? 'pi' : 'local',
      limitations: this.limits,
      source_sha256: this.ws.digest,
      style: recipe.style,
      artwork:
        artwork && Object.values(current).some((value) => value.includes(artwork)) ? artwork : undefined,
      initial_style: journal.initialStyle,
      play:
        this.rounds.length && !this.rounds[0].errors.length && (!stage || recipe.production?.proofs.length)
          ? 'play/' + playable
          : null,
      best,
      rounds,
    }
    // Feedback is useful to this run's reviewers, not a permanent design rule.
    if (recipe.notebook)
      recipe.style.refinements = recipe.style.refinements.filter((x) => !x.startsWith('玩家反馈：'))
    await save(join(out, 'project.json'), recipe)
    if (stage && recipe.production && progress && board)
      this.deps.controller?.production(recipe.production, this.acceptedProof ? board : progress)
    await writeAtomic(join(out, 'changes.patch'), patch)
    await saveRun(out, data)
    if (visualPreview) this.deps.previewReady?.()
    this.deps.changes?.(changes, current, this.ws.digest)
    const attempts = rounds.filter((r) => r.decision !== 'baseline').length
    const valid = !!(data.play && final?.captures.length && !final.errors.length)
    // Used when the service is unavailable or the call budget is exhausted.
    // Never present a proposed hypothesis as a verified outcome.
    const lines: string[] = []
    if (this.deps.localScan && valid && overall !== 'failed')
      lines.push(describeScan(recipe.checks.length, final.issues))
    else {
      if (changes.files.length && valid) {
        const files =
          changes.files.length <= 2
            ? changes.files.map((f) => f.path).join('、')
            : changes.files.length + ' 个文件'
        lines.push('我在副本里改了 ' + files + '。')
      } else if (attempts && !changes.files.length) lines.push('这次试了 ' + attempts + ' 轮，没有保留改动。')
      if (overall !== 'passed' || !changes.files.length) lines.push(detail.replace(/[。.]+$/, '') + '。')
      if (valid) {
        const count = measured?.retained.filter((t) => t.count > 0 && t.count === t.passed).length ?? 0
        const passed = measured?.retained.length
          ? count === measured.retained.length
            ? count + ' 项指定检查全部通过'
            : '通过了 ' + count + ' / ' + measured.retained.length + ' 项指定检查'
          : ''
        lines.push(
          '我重新跑了 ' +
            final.captures.length +
            ' 个场景，共 ' +
            final.captures.reduce((n, c) => n + c.frames.length, 0) +
            ' 步' +
            (passed ? '，' + passed : '') +
            '。',
        )
        if (visualPreview) lines.push('可以对照前后画面或直接试玩，风格是否合适由你判断。')
      }
      const last = this.rounds.at(-1)
      if (last?.decision === 'rejected' && !changes.files.length && !detail.includes(last.reason))
        lines.push('上一次没保留的原因：' + last.reason)
      if (this.prototypes.size)
        lines.push('另有 ' + this.prototypes.size + ' 个通过复测的原型，可单独开分支。')
    }
    this.deps.outcome?.(lines.join('').slice(0, 1400))
    if (valid && quality) this.deps.quality?.(quality)
    if (stage && recipe.production) {
      this.deps.controller?.contract(retainedCriteria(recipe.production))
    } else if (valid && this.criteria && this.deps.objective) {
      const unfinished =
        status === 'passed'
          ? undefined
          : { criteria: this.deps.objective, visualChange: !!this.initialDesign }
      this.deps.controller?.contract(this.criteria, unfinished)
    }
    // Persist before the interactive boundary, but notify only once when
    // the closing checkpoint carries the very same proof.
    if (valid && stage && this.acceptedProof && this.acceptedProof !== this.publishedProof) {
      await this.deps.stageVerified?.(recipe, this.ws.info.engine)
      this.publishedProof = this.acceptedProof
    }
    this.deps.checkpoint?.(valid)
    this.deps.receipt?.({
      visualPreview,
      goal,
      status: overall,
      stages,
      pending,
      production: recipe.production,
      reason: detail,
      valid,
      measured,
      criteria: this.criteria,
      style: recipe.style.name,
      preferences: recipe.notebook?.preferences,
      instructions: this.project.style.refinements.filter((v) => v.startsWith('玩家反馈：')).slice(-5),
      changes,
      patch: patch.slice(0, 8000),
      attempts: rounds.slice(1).map((r) => ({
        decision: r.decision,
        gate: r.gate,
        prototype: r.prototype,
        proposal: r.hypothesis.slice(0, 350),
        reason: r.reason.slice(0, 350),
      })),
      remaining: final?.issues.slice(0, 8).map((i) => i.message.slice(0, 180)),
      experience: valid ? final.captures.map(journeyStats) : [],
      verified: valid
        ? final.captures.map((c) => ({ scenario: c.scenario, steps: c.frames.map((f) => f.step) }))
        : [],
      review: String(final?.visual.summary ?? '').slice(0, 700),
      limits: this.limits,
    })
    await this.deps.report(out, data)
    if (status === 'passed' || this.replanning) {
      journal.rounds = rounds
      journal.stages = stages
      journal.best = best
    }
    return status
  }

  private async observe(root: string, name: string, baseline?: Evidence, repeat = false): Promise<Evidence> {
    // Brand new controls cannot be clicked on the old build. Never fabricate
    // before-frames: old routes still run twice, additions run on each candidate.
    const stage = this.deps.productionStage
    const before = stage && root === this.ws.root
    const project = before ? stage.previous : this.project
    const scenarios = this.pairRandom ? pairedScenes(project.scenarios) : project.scenarios
    const progress = this.ws.info.engine === 'web' ? this.deps.progress : undefined
    const prior = this.reusable
    const cached = new Set(before && prior ? scenarios.map((_, i) => i) : this.untouched)
    const indices = scenarios.flatMap((_, i) => (cached.has(i) ? [] : [i]))
    const fresh = indices.map((i) => scenarios[i])
    const total = fresh.reduce((count, scene) => count + scene.steps.length, 0)
    const version = root === this.ws.root ? 'original' : 'candidate'
    let completed = 0
    let captures
    try {
      if (fresh.length) progress?.({ phase: 'replay', version, repeat, total, completed })
      const batch = await replayAll(this.browser, root, fresh, this.ws.output, name, this.deps.signal, {
        concurrent: this.concurrent,
        workers: this.workers,
        indices,
        captured: (scene, step) =>
          progress?.({ phase: 'replay', version, repeat, total, completed: ++completed, scene, step }),
      })
      let next = 0
      captures = scenarios.map((_, i) =>
        cached.has(i) ? (repeat ? prior!.second : prior!.first)[i] : batch[next++],
      )
      if (!repeat && cached.size) {
        const note =
          (before ? '基线' : '增量回归') +
          '：复用 ' +
          cached.size +
          ' 条已双测路线，本次重跑 ' +
          fresh.length +
          ' 条。'
        this.deps.log(note)
        this.limits.push(note)
      }
    } finally {
      if (fresh.length) progress?.()
    }
    const evidence = evaluate(
      project,
      captures,
      baseline,
      before ? retainedCriteria(project.production!) : this.criteria,
      this.deps.objective,
      stage?.previous.scenarios.length,
    )
    if (before)
      evidence.issues.push({
        scenario: project.scenarios[0].id,
        step: project.scenarios[0].steps[0].id,
        kind: 'target:production',
        probe: this.title,
        message: '待制作并核验：' + this.title,
        actual: '尚未验证',
        target: '完成阶段内容与试玩',
      })
    if (baseline && !evidence.errors.length)
      evidence.errors.push(
        ...interactionErrors(baseline.captures, captures, this.project, this.deps.objective ?? this.criteria),
      )
    return evidence
  }

  private async repeat(root: string, name: string, first: Evidence, baseline: Evidence) {
    const repeat = await this.observe(root, name, baseline, true)
    const errors = verifyRepeat(first, repeat)
    if (!errors.length && root !== this.ws.root && this.deps.productionStage) {
      try {
        this.deps.productionStage.confirm(repeat)
      } catch (error) {
        if (error instanceof EvidenceGap) {
          this.evidenceGap = '补充验收路线：' + error.message
        }
        errors.push('制作复测：' + (error instanceof Error ? error.message : String(error)))
      }
    }
    if (!errors.length) this.repeats.set(first.captures, repeat.captures)
    first.errors.push(...errors)
    let note: string | undefined
    if (!errors.length && first === baseline) {
      this.deps.baselinePair?.(this.project, first, repeat)
      const uncovered = first.captures.some((c) =>
        c.frames.some((f) => !Object.keys(f.state).length && !Object.keys(f.probes).length),
      )
      if (uncovered) {
        // An animated Canvas can legitimately differ. A screenshot is not a gameplay assertion.
        const changed = await this.changedFrames(first, repeat)
        note =
          '部分步骤无状态或探针；' +
          (changed ? '两次采样画面存在差异' : '两次采样图相同') +
          '，不能确认游戏结果一致。'
        this.limits.push(note)
        this.deps.log(note)
      } else if (this.project.scenarios.some((s) => !s.state)) {
        note = '两次回放的已配置规则检查结果一致，未核实全部内部状态'
      }
      if (note) this.baselineNote = note
    }
    await save(join(this.ws.output, 'evidence', name, 'check.json'), {
      captures: repeat.captures,
      errors,
      note,
    })
  }

  private async next(files: Sources, best: Evidence, retained: Project) {
    if (this.deps.model) {
      if (
        !this.used &&
        this.stage === 1 &&
        this.deps.pendingReview &&
        this.visual &&
        !this.directed &&
        this.referenceHash &&
        !this.deps.hasSteering?.()
      ) {
        const pending = await this.deps.pendingReview()
        if (
          pending &&
          pending.reference === this.referenceHash &&
          pending.artwork === retained.style.artwork &&
          pending.scope === this.deps.profile?.visualScope &&
          isDeepStrictEqual(pending.frame, this.deps.designFrame) &&
          pending.proposal.edits.every((e) => Object.hasOwn(files, e.path))
        ) {
          this.deps.log('恢复待复核工作稿 · 重新回放、对稿和验收，未直接采纳')
          return pending.proposal
        }
      }
      const last = this.rounds.at(-1)
      const repair =
        last?.decision === 'rejected' &&
        !last.prototype &&
        last.gate !== 'redirect' &&
        last.parent === (this.best ? this.offset + this.best : this.journey.best)
          ? last.edits
          : undefined
      const frame = last?.visual.previewFrame
      const repairScreen =
        repair?.length && last?.visual.designCheck?.repairs.length && frame
          ? last.captures[frame.scene]?.frames[frame.step]?.image
          : undefined
      return this.deps.model.propose(
        structuredClone(retained),
        this.ws.output,
        structuredClone(best),
        { ...files },
        proposalHistory(this.rounds, this.project.memory),
        this.project.max_rounds - this.offset - this.used,
        repair && structuredClone(repair),
        repairScreen,
      )
    }
    for (const option of suggestions(retained, best, files)) {
      const id = fingerprint(retained, files, option, this.referenceHash, this.deps)
      if (!this.rejected.some((item) => item.key === id)) return option
    }
  }

  private async review(evidence: Evidence, best?: Evidence) {
    const { model, signal } = this.deps
    const blind = this.visual && !this.preview
    if (!model || (!blind && !this.project.questions.length)) return
    signal?.throwIfAborted()
    const current = this.retainedRecipe()
    delete current.memory
    const inspection = blindEvidence(evidence)
    const comparison = blind && best ? blindEvidence(best) : undefined
    // Blind comparison requires matched pairs. New routes have no "before";
    // the production audit sees them and verifies the full candidate separately.
    if (this.deps.productionStage) {
      current.scenarios = structuredClone(this.deps.productionStage.previous.scenarios)
      inspection.captures = inspection.captures.slice(0, current.scenarios.length)
      if (comparison) comparison.captures = comparison.captures.slice(0, current.scenarios.length)
    }
    await model.review(
      current,
      this.ws.output,
      inspection,
      comparison,
      !blind,
      this.deps.profile?.visualScope,
    )
    signal?.throwIfAborted()
    // Only the review channel may be appended; gameplay and metric evidence stays authoritative.
    if (blind) evidence.visual = inspection.visual
    evidence.issues.push(...inspection.issues.filter((i) => blind || i.kind === 'answer'))
  }

  /** A byte-identical series cannot demonstrate a visual improvement; differences alone never prove one. */
  private async changedFrames(best: Evidence, candidate: Evidence, prioritize = false) {
    const target = prioritize && this.deps.designFrame
    const frames = candidate.captures.flatMap((capture, i) =>
      capture.frames.map((frame, n) => ({
        i,
        n,
        frame,
        focus: !!target && target.scenario === capture.scenario && target.step === frame.step,
      })),
    )
    if (target) frames.sort((a, b) => Number(b.focus) - Number(a.focus))
    for (const { i, n, frame } of frames) {
      this.deps.signal?.throwIfAborted()
      const other = best.captures[i]?.frames[n]
      if (!other) continue
      const a = await readFile(join(this.ws.output, frame.image))
      const b = await readFile(join(this.ws.output, other.image))
      if (!a.equals(b)) return { scene: i, step: n }
    }
    return false
  }

  private async sampleButton(
    root: string,
    evidence: Evidence,
    at: { scene: number; step: number },
    reserve: boolean,
  ) {
    const charge = this.deps.probeButton
    if (!charge || !this.browser.buttonStates || this.deps.hasSteering?.()) return
    const scene = (this.pairRandom ? pairedScenes(this.project.scenarios) : this.project.scenarios)[at.scene]
    const frame = evidence.captures[at.scene].frames[at.step]
    if (!frame.interaction || !scene || scene.steps[at.step]?.id !== frame.step) return
    let tried = false
    try {
      const result = await this.browser.buttonStates(
        root,
        { ...scene, steps: scene.steps.slice(0, at.step + 1) },
        this.ws.output,
        frame.interaction,
        (steps) => (tried = charge(steps, reserve)),
      )
      this.deps.signal?.throwIfAborted()
      if (result?.images.length === buttonPoses.length) {
        const hashes: string[] = []
        for (const [i, pose] of buttonPoses.entries()) {
          const bytes = result.images[i]
          await writeAtomic(join(this.ws.output, buttonImage(frame.image, pose)), bytes)
          hashes.push(createHash('sha256').update(bytes).digest('hex'))
        }
        evidence.visual.buttonProof = { selector: result.selector, hashes }
        this.deps.log('实机抽测 · ' + result.selector + ' · 常态、聚焦、悬停、按下')
      }
    } catch {
      this.deps.signal?.throwIfAborted()
      // Optional input failed or the view changed. Never infer a state from
      // a missing picture, nor fail a verified replay for this reason.
    }
    if (tried && !evidence.visual.buttonProof)
      this.deps.log('无法稳定抽测这个画面的按钮，未据此判断交互反馈。')
    return tried
  }

  // A reviewer can compose a withheld route from the game's existing inputs,
  // not inject arbitrary selectors, script, URL or state. Run it twice.
  private async challenge(root: string, label: string, test: Challenge) {
    const scene = this.project.scenarios.find((s) => s.id === test.scenario)
    const start = scene?.steps[0]
    if (!scene || !start || start.click || start.key || start.point) throw Error('独立复查须从无输入观察开始')
    const steps = test.actions.map((id, i) => {
      const step = scene.steps.find((s) => s.id === id)
      if (!step || !(step.click || step.key || step.point)) throw Error('复查只能组合已授权的输入：' + id)
      return { ...step, id: 'probe-' + i, guarded: true, expect: {}, text: {} }
    })
    const route = { ...scene, steps: [{ ...start, id: 'opening' }, ...steps] }
    let states
    for (const suffix of ['-a', '-b']) {
      if (this.expired) throw Error('独立复查时间不足')
      const [capture] = await replayAll(
        this.browser,
        root,
        [route],
        this.ws.output,
        label + suffix,
        this.deps.signal,
      )
      await save(join(this.ws.output, 'evidence', label + suffix, 'check.json'), { test, capture })
      checkChallenge(test, capture)
      const observed = capture.frames.map((f) => f.state)
      if (states && !isDeepStrictEqual(states, observed)) throw Error('独立复查结果漂移：' + test.risk)
      states = observed
    }
    this.deps.log('独立复查通过：' + test.risk)
  }
  private async attempt(n: number, change: Proposal, id: string, baseline: Evidence, best: Evidence) {
    let evidence: Evidence = { captures: [], issues: [], errors: [], visual: {} }
    let gate: FailureGate | undefined
    let reason = '该修改已在同一版本试过，拒绝重复'
    let prototype = false
    const reject = (at: FailureGate, message: string) => {
      gate = at
      reason = message
      return false
    }
    if (this.rejected.some((item) => item.key === id) || (change.prototype && this.prototypes.has(id)))
      return { evidence, keep: false, reason, prototype, gate: 'duplicate' as const }
    try {
      const keep = await this.ws.trial(
        change.edits,
        async (root) => {
          const label = 'round-' + (this.offset + n)
          const changed = [...new Set(change.edits.map((e) => e.path))]
          const stage = this.deps.productionStage
          this.untouched =
            stage &&
            !stage.final &&
            this.reusable &&
            (await this.reusable.matches(this.ws.root, stage.previous, this.deps.signal))
              ? this.reusable.unaffected(changed, this.project.scenarios)
              : []
          evidence = await this.observe(root, label, baseline)
          const failure = regression(best, evidence)
          if (failure) return reject(evidence.errors.length ? 'replay' : 'regression', failure)
          if (this.directed && this.targetFailures(evidence) >= this.targetFailures(best))
            return reject('objective', '未解决本次指定的验收目标')

          // Prior visual success is a guard, not an instruction to redesign again.
          // With identical frames the original blind assessment remains applicable.
          const different =
            (this.visual || !this.directed) && (await this.changedFrames(best, evidence, true))
          const unchanged = (this.visual || !this.directed) && !different
          if (unchanged && !this.directed)
            return reject(
              'visual',
              '采样画面与当前最佳版完全一致，无法证明视觉改善。请核对回放是否到达改动所在的界面。',
            )
          if (this.initialDesign === 'large' && layoutChanged(baseline.captures, evidence.captures) === false)
            return reject(
              'layout',
              '未观察到主要区域或控件的实质重排。请重建构图和层级，不要只换颜色或微调间距。',
            )
          if (unchanged) {
            evidence.visual = best.visual
            evidence.issues.push(...best.issues.filter((i) => i.kind === 'answer' || i.kind === 'visual'))
          } else await this.review(evidence, best)
          const choice = this.preview
            ? this.previewChoice(best, evidence)
            : decide(best, evidence, this.visual && !unchanged, this.initialDesign)
          if (!choice.keep) return reject('review', choice.reason)

          const { model } = this.deps
          let checked = ''
          if (
            !this.directed &&
            different &&
            model?.matchDesign &&
            this.project.style.blueprint &&
            this.project.style.reference
          ) {
            const capture = evidence.captures[different.scene]
            const frame = capture.frames[different.step]
            const position = { scenario: capture.scenario, step: frame.step }
            const sampled = await this.sampleButton(root, evidence, different, true)
            const previous = this.rounds.at(-1)
            const priorRepairs =
              previous?.gate === 'review' &&
              previous.decision === 'rejected' &&
              !previous.prototype &&
              previous.parent === (this.best ? this.offset + this.best : this.journey.best) &&
              isDeepStrictEqual(previous.visual.previewFrame, different)
                ? previous.visual.designCheck?.repairs
                : undefined
            this.deps.log(
              '实机对稿 · ' + capture.scenario + ' / ' + frame.step + ' · 核对构图、按钮、材质与字形',
            )
            const match = await model
              .matchDesign(
                this.retainedRecipe(),
                this.ws.output,
                frame.image,
                position,
                this.title,
                evidence.visual.buttonProof?.selector,
                priorRepairs,
              )
              .catch((error) => {
                // trial() rolls back the filesystem on an exception. Preserve
                // the verified inputs and pending edit in the sealed history,
                // never in the retained version and never as a passing check.
                if (
                  !change.prototype &&
                  this.referenceHash &&
                  !this.deps.signal?.aborted &&
                  !this.deps.hasSteering?.()
                ) {
                  const parent = this.best ? this.offset + this.best : this.journey.best
                  const reason = '实机对稿中断，已保留待复核的工作稿，未写入保留版。'
                  evidence.visual.pendingDesign = { reference: this.referenceHash, frame: position }
                  evidence.visual.previewFrame = different
                  this.rounds.push(round(n, evidence, 'rejected', reason, change, false, parent, 'review'))
                  this.deps.log(reason)
                }
                throw error
              })
            this.deps.signal?.throwIfAborted()
            checked = '实机对稿：' + match.summary
            evidence.visual.designCheck = match
            evidence.visual.previewFrame = different
            evidence.visual.summary = [evidence.visual.summary, checked].filter(Boolean).join('\n')
            if (match.repairs.length) return reject('review', '对稿返修：' + match.repairs.join('；'))
            if (!sampled) await this.sampleButton(root, evidence, different, false)
          }

          this.deps.log('复测候选：从相同初始条件重新操作')
          const measured = evaluate(
            this.project,
            evidence.captures,
            baseline,
            this.criteria,
            this.deps.objective,
            this.deps.productionStage?.previous.scenarios.length,
          )
          await this.repeat(root, label + '-repeat', measured, baseline)
          if (measured.errors.length) {
            evidence.errors.push(...measured.errors)
            return reject('repeat', measured.errors[0])
          }
          if (this.deps.productionStage) {
            if (evidence.issues.length) return reject('objective', '制作阶段仍有未通过的检查')
            const source = await this.ws.read()
            const files = {
              ...source,
              ...applyEdits(source, change.edits, this.deps.method?.edit === 'file'),
            }
            try {
              let probe = 0
              this.proofs.set(
                evidence,
                await this.deps.productionStage.verify(evidence, files, changed, (test) =>
                  this.challenge(root, label + '-probe-' + ++probe, test),
                ),
              )
            } catch (error) {
              this.deps.signal?.throwIfAborted()
              return reject(
                'objective',
                '制作验收：' + (error instanceof Error ? error.message : String(error)),
              )
            }
            if (this.expired) return reject('objective', '已到时间预算，未采纳')
          }
          if (this.deps.hasSteering?.()) return reject('redirect', '收到新引导，未把旧方向的候选写入保留版')
          if (change.prototype && evidence.issues.some((i) => i.kind !== 'visual'))
            return reject('objective', '候选尚有未通过的实测指标，不能作为已验证原型')
          prototype = !!change.prototype
          if (this.preview)
            evidence.visual = {
              ...evidence.visual,
              manual: true,
              previewFrame: different || undefined,
              summary: checked || '实机画面有变化，未做自动美术盲评。请对照实际效果取舍。',
            }
          reason = prototype ? '备选原型 · 通过检查但不覆盖当前路线' : choice.reason
          return !prototype
        },
        this.deps.method ? this.deps.method.edit === 'file' : this.ws.visualScope !== 'small',
        this.browser instanceof Browser,
      )
      return { evidence, keep, reason, prototype, gate }
    } catch (error) {
      if (!(error instanceof InvalidEdit)) throw error
      return { evidence, keep: false, reason: error.message, prototype: false, gate: 'edit' as const }
    }
  }
  private previewChoice(best: Evidence, candidate: Evidence) {
    const blocked = regression(best, candidate)
    if (blocked) return { keep: false, reason: blocked }
    const failed = this.targetFailures(candidate)
    if (failed && failed >= this.targetFailures(best))
      return { keep: false, reason: '没有改善本次要求的实测指标。' }
    if (candidate.issues.some((i) => i.kind === 'answer'))
      return { keep: false, reason: '画面中的关键信息仍未正确识别。' }
    if (this.best > 0 && candidate.issues.length >= best.issues.length)
      return { keep: false, reason: '本次调整没有解决更多实测问题，保留上一版。' }
    return { keep: true, reason: '实机复测未发现新增问题，画面效果留给你判断。' }
  }

  private async compete(
    n: number,
    change: Proposal,
    files: Sources,
    retained: Project,
    baseline: Evidence,
    best: Evidence,
  ) {
    const { alternatives, ...first } = change
    const changes = [
      first,
      ...(alternatives ?? []).map(({ name, edits }) => ({ ...first, hypothesis: name, edits })),
    ]
    const group = changes.length > 1
    if (this.offset + n + changes.length - 1 > this.project.max_rounds) throw Error('候选超出可用轮数。')
    const results = []
    for (const option of changes) {
      this.deps.signal?.throwIfAborted()
      if (this.expired || this.deps.hasSteering?.()) break
      const id = fingerprint(retained, files, option, this.referenceHash, this.deps)
      const outcome = await this.attempt(
        n + results.length,
        group ? { ...option, prototype: true } : option,
        id,
        baseline,
        best,
      )
      results.push({ ...outcome, id, change: option })
    }
    if (!group || results.length !== changes.length) return results
    const eligible = results.filter((r) => r.prototype)
    const criteria = this.deps.objective ?? this.criteria
    if (!criteria || !this.deps.model) throw Error('多方案比较需要显式的验收标准与评审。')
    const model = this.deps.model
    const chosen = await winner(
      eligible.map((r) => r.evidence),
      criteria,
      async (left, right) => {
        if (this.expired || this.deps.hasSteering?.() || this.preview) return 'dispute'
        const inspection = blindEvidence(left)
        const project = this.retainedRecipe()
        delete project.memory
        project.questions = []
        await model.review(project, this.ws.output, inspection, blindEvidence(right), false, 'balanced')
        return visualChoice(inspection)
      },
    )
    if (chosen === undefined) {
      for (const item of eligible) item.reason = '通过复测，候选间没有一致优势，留作独立分支'
      return results
    }
    const pick = eligible[chosen]
    if (this.expired || this.deps.hasSteering?.()) return results
    if (!isDeepStrictEqual(files, await this.ws.read())) throw Error('候选对照期间保留版变化。')
    const check = evaluate(
      this.project,
      pick.evidence.captures,
      baseline,
      this.criteria,
      this.deps.objective,
      this.deps.productionStage?.previous.scenarios.length,
    )
    pick.keep = await this.ws.trial(
      pick.change.edits,
      async (root) => {
        await this.repeat(root, 'selection-' + (this.offset + n), check, baseline)
        return !check.errors.length && !this.expired && !this.deps.hasSteering?.()
      },
      this.deps.method?.edit === 'file',
    )
    if (pick.keep) {
      pick.prototype = false
      pick.reason =
        eligible.length === 1 ? '唯一通过验收的方案，重建复测通过' : '同源候选对比胜出，重建复测通过'
    } else if (check.errors.length) {
      pick.prototype = false
      pick.gate = 'repeat'
      pick.evidence.errors.push(...check.errors)
      pick.reason = '重建复测失败：' + check.errors[0]
    }
    return results
  }

  private async hashReference() {
    if (!this.project.style.reference) return
    const path = join(this.ws.output, this.project.style.reference)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path, { signal: this.deps.signal })) hash.update(chunk)
    this.referenceHash = hash.digest('hex')
  }

  // Take messages only at a boundary between independent judgments. Re-evaluate
  // the retained frames, never just compare a new rubric with a stale verdict.
  private async redirect(stage: string, best?: Evidence) {
    if (!this.deps.model) return false
    this.deps.signal?.throwIfAborted()
    const messages = this.deps.steer?.(stage) ?? []
    if (!messages.length) return false
    applyGuidance(this.project, messages)
    if (this.deps.planner) {
      this.replanning = '收到新引导，请重新评估目标与方法。'
      return true
    }
    if (best) {
      const fresh = evaluate(this.project, best.captures, undefined, this.criteria)
      await this.review(fresh)
      Object.assign(best, fresh)
      const previous = this.rounds[this.best]
      Object.assign(previous, fresh, { issues: fresh.issues.map((i) => ({ ...i, id: key(i) })) })
    }
    return true
  }

  async run(): Promise<Status> {
    try {
      // The previous checkpoint stays usable while we verify additions to its contract.
      if (this.stage === 1)
        await save(join(this.ws.output, 'project.json'), this.deps.productionStage?.previous ?? this.project)
      const cache = this.journey.regression
      const stage = this.deps.productionStage
      if (
        this.cacheable &&
        stage &&
        cache &&
        (await cache.matches(this.ws.root, stage.previous, this.deps.signal))
      )
        this.reusable = cache
      else this.deps.log('建立基线：重复回放并核实状态')
      if (this.pairRandom) this.deps.log('画面对照 · 每条路线沿用相同的随机开局，不改变试玩版。')
      const label = this.stage === 1 ? 'round-0' : 'stage-' + this.stage
      let baseline = await this.observe(this.ws.root, label)
      if (baseline.errors.length && this.deps.recoverRoute) {
        const scenes = await this.deps.recoverRoute(baseline)
        if (scenes) {
          this.project.scenarios = scenes
          if (this.criteria) validateCriteria(this.criteria, this.project)
          if (this.stage === 1) await save(join(this.ws.output, 'project.json'), this.project)
          baseline = await this.observe(this.ws.root, label)
        }
      }
      if (!baseline.errors.length && !this.reusable)
        await this.repeat(this.ws.root, this.stage === 1 ? 'repeat' : label + '-repeat', baseline, baseline)
      const error = baseline.errors[0]
      this.rounds.push(round(0, baseline, 'baseline', error ?? this.baselineNote))
      if (error) return this.checkpoint('failed', error)
      // Don't spend an image call on an unreachable screen. The model chooses a
      // scene/step, but only a successfully replayed host frame can become its input.
      if (!this.deps.hasSteering?.() && !this.expired) await this.deps.prepareDesign?.(baseline)
      // An unavailable design prevents edits, not a diagnosis of the real game.
      // optimize() checks the block before any proposal or success decision.
      if (!this.directed) await this.hashReference()
      if (this.deps.model) {
        if (!this.visual && !this.criteria?.targets.length)
          return this.checkpoint(
            'partial',
            '未指定可验证的任务指标，不试改。请先提供可复现的状态、控件或性能目标。',
          )
        this.deps.log(
          this.art.blocked
            ? '诊断基线：设计稿未通过，只核对实机，不试改。'
            : this.preview
              ? '准备实机版：原版操作已复测，改好后会用相同步骤核对。'
              : this.visual
                ? '独立评审：原版关键帧与风格约束'
                : '核对实测目标和原有断言，不做美术盲评',
        )
        await this.redirect('基线评审')
        await this.review(baseline)
        this.rounds[0] = round(0, baseline, 'baseline', this.baselineNote)
      } else if (
        !this.criteria?.targets.length &&
        !this.project.scenarios.some((s) =>
          s.steps.some(
            (step) =>
              Object.keys(step.probes).length ||
              Object.keys(step.expect).length ||
              Object.keys(step.text).length,
          ),
        )
      ) {
        const repeat = this.repeats.get(baseline.captures)
        if (!repeat || !this.deps.fallbackCheck)
          return this.checkpoint('partial', '未配置探针或状态断言，不能判断是否达标')
        try {
          this.deps.fallbackCheck(baseline.captures, repeat)
        } catch (error) {
          return this.checkpoint('partial', error instanceof Error ? error.message : String(error))
        }
        this.deps.log('项目未配置断言，已用指定状态目标核对两轮实测结果。')
      }
      return await this.optimize(baseline)
    } catch (error) {
      const reason = this.deps.signal?.aborted ? '任务取消，保留当前最佳版本' : String(error)
      await this.checkpoint(this.deps.signal?.aborted ? 'partial' : 'failed', reason)
      throw error
    }
  }

  private async optimize(baseline: Evidence): Promise<Status> {
    let best = baseline,
      stale = 0
    const { log, signal } = this.deps
    signal?.throwIfAborted()
    await this.redirect('基线复核', best)
    if (this.art.blocked) return this.checkpoint('partial', this.art.blocked)
    const initial = this.finished(
      best,
      this.deps.artworkInput ? '换图副本通过本轮检查，原工程未改动' : '原版通过本轮检查，未修改文件',
    )
    if (initial) return initial
    if (!this.project.max_rounds)
      return this.checkpoint('partial', '发现 ' + best.issues.length + ' 项待解决问题')
    await this.checkpoint('partial', '基线已建立，等待试改')
    for (let n = 1; this.offset + n <= this.project.max_rounds; n++) {
      signal?.throwIfAborted()
      if (this.expired) return this.checkpoint('partial', '已用完时间预算，保留最佳版本')
      log(
        '第 ' +
          (this.offset + n) +
          ' 轮 · ' +
          (this.initialDesign === 'large'
            ? '整屏重构与功能核对'
            : this.initialDesign === 'balanced'
              ? '局部重排与功能核对'
              : '检查 ' + best.issues.length + ' 处问题'),
      )
      await this.deps.boundary?.('准备提案', { round: this.offset + n })
      signal?.throwIfAborted()
      const files = await this.ws.read()
      let retained: Project
      let change: Proposal | undefined
      for (;;) {
        await this.redirect('第 ' + n + ' 轮提案', best)
        if (this.art.blocked) return this.checkpoint('partial', this.art.blocked)
        const guided = this.finished(best, '最新引导下的检查均已通过')
        if (guided) return guided
        if (this.expired) return this.checkpoint('partial', '已用完时间预算')
        retained = this.retainedRecipe()
        change = await this.next(files, best, retained)
        if (!(await this.redirect('第 ' + n + ' 轮试改前', best))) break
        log('已放弃未执行的旧提案，按最新引导重新规划')
      }
      signal?.throwIfAborted()
      if (change?.replan) {
        this.replanning = change.replan
        return this.checkpoint('partial', change.replan)
      }
      if (!change?.edits.length) {
        return this.checkpoint('partial', change?.hypothesis || '当前约束内没有新的安全改法')
      }
      const parent = this.best ? this.offset + this.best : this.journey.best
      const attempts = await this.compete(n, change, files, retained, baseline, best)
      if (!attempts.length) {
        if (await this.redirect('提案后', best)) {
          n--
          continue
        }
        return this.checkpoint('partial', '时间预算已用完')
      }
      const starting = best
      for (const [i, attempt] of attempts.entries()) {
        const { evidence, keep, reason, prototype, id, gate, change: option } = attempt
        if (
          !prototype &&
          !option.prototype &&
          !this.preview &&
          !this.deps.hasSteering?.() &&
          this.deps.observed
        ) {
          this.deps.observed(trialEvents(this.ws.info.engine, option.edits, starting, evidence, keep))
        }
        this.rounds.push(
          round(n + i, evidence, keep ? 'accepted' : 'rejected', reason, option, prototype, parent, gate),
        )
        log(prototype ? reason : (keep ? '保留：' : '撤回：') + reason)
        if (prototype) this.prototypes.add(id)
        else if (keep) {
          this.acceptedProof = this.proofs.get(evidence)
          this.journey.regression = undefined
          const second = this.repeats.get(evidence.captures)
          if (this.acceptedProof && second && this.cacheable && !this.deps.productionStage?.final) {
            try {
              this.journey.regression = await RegressionIndex.build(
                this.ws.root,
                this.retainedRecipe(),
                evidence.captures,
                second,
                this.deps.signal,
              )
            } catch {
              this.deps.log('未缓存回放依赖，下阶段将完整复测。')
            }
          }
          best = evidence
          this.best = n + i
        } else if (gate !== 'redirect' && !this.rejected.some((item) => item.key === id)) {
          this.rejected.push({ key: id, hypothesis: option.hypothesis, reason, gate })
        }
      }
      n += attempts.length - 1
      // A revision that closes an art gap is progress. Replanning here would
      // discard the recoverable draft and force the next edit to start over.
      const priorGaps = this.rounds.at(-attempts.length - 1)?.visual.designCheck?.repairs.length
      const gaps = this.rounds.at(-1)?.visual.designCheck?.repairs.length
      if (attempts.some((r) => r.keep) || (attempts.length === 1 && gaps && priorGaps && gaps < priorGaps))
        stale = 0
      else if (!attempts.some((r) => r.prototype)) stale++
      if (this.deps.boundary) {
        await this.checkpoint('partial', '第 ' + n + ' 轮复测结束，保留当前最佳版本')
        for (const [index, a] of attempts.entries())
          await this.deps.boundary('本轮验收', {
            round: this.offset + n - attempts.length + 1 + index,
            accepted: a.keep,
            reason: a.reason,
            hypothesis: a.change.hypothesis,
          })
        signal?.throwIfAborted()
      }
      if (await this.redirect('第 ' + n + ' 轮复核', best)) stale = 0
      if (this.art.blocked) return this.checkpoint('partial', this.art.blocked)
      if (this.evidenceGap && !this.acceptedProof) this.replanning ??= this.evidenceGap
      const complete = this.finished(best, '配置的检查项均已通过')
      if (complete) return complete
      if (stale >= this.project.patience) {
        if (this.deps.adaptive && this.offset + n < this.project.max_rounds) {
          this.replanning =
            '连续 ' + stale + ' 轮未通过。请核实原因，改变假设、工具或方法；无有效替代方案时报告缺口。'
          return this.checkpoint('partial', this.replanning)
        }
        return this.checkpoint('partial', '连续 ' + stale + ' 轮未通过，已提前停止')
      }
      if (!this.deps.boundary) await this.checkpoint('partial', '尚有未解决的问题')
    }
    return this.checkpoint(
      'partial',
      this.prototypes.size
        ? '已保留通过复测的备选原型，主线未自动切换'
        : this.initialDesign
          ? '已达轮数上限，没有通过验收的新设计'
          : '已达轮数上限，仍有未通过的检查',
    )
  }
}
