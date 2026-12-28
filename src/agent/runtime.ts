import type { GameAdapter } from '../adapters/index.js'
import { session as resourceSession } from '../storage/runtime.js'
import {
  activate,
  combineCriteria,
  emptyBoard,
  pendingTitles,
  readyNodes,
  revise,
  settle,
} from './objectives.js'
import { resolveMethod } from './method.js'
import { Drafts } from './drafts.js'
import { missedClick } from './route-repair.js'
import { editorView } from './editing.js'
import { Fieldwork, type Report } from './fieldwork.js'
import { playModes, playModeFor, usage } from './play-policy.js'
import { patterns, recall } from './experience.js'
import { selectLessons } from './lessons.js'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { ViewSchema, type View } from '../browser/index.js'
import {
  ProjectSchema,
  type Dependencies,
  type DesignDraft,
  type Options,
  type Project,
  type Model,
  type Proposal,
  type Status,
  type Evidence,
} from '../core/contracts.js'
import { allowsConcept, ArtDirector } from '../core/art.js'
import { CriteriaSchema, validateCriteria } from '../core/criteria.js'
import { Journey } from '../core/history.js'
import { evaluate, regression } from '../core/review.js'
import { Session, save } from '../core/session.js'
import { auditDesign, restoreProduction, stageGate } from './producer.js'
import { consult, compactRoutes, productView } from './library.js'
import { scaffold, selectedKits } from './kits.js'
import { proposeDesign, replayContract, type Design } from './production.js'
import { agentFileLimit, restoreArtwork, copyReference, type Workspace } from '../core/workspace.js'
import { editorShots, imagesFor } from '../pi/review.js'
import { ModelFailure } from '../pi/progress.js'
import type { Planner } from '../pi/orchestrate.js'
import type { Sources } from '../core/edits.js'
import { strategyFor, type Action } from './actions.js'
import { Controller } from './control.js'
import { ProjectSources } from './sources.js'
import { bounded, relevant, samples } from './evidence.js'

type Input = {
  opts: Options
  deps: Dependencies & { model: Model; planner: Planner }
  ws: Workspace
  browser: GameAdapter
  recipe?: Project
  lock: boolean
  notes: string
  video: boolean
  deadline: number
}
type Experiment = Extract<Action, { tool: 'experiment' }>
type ExperimentPlan = {
  productionStage?: Dependencies['productionStage']
  action: Experiment
  approach: ReturnType<typeof resolveMethod>
  objective: Experiment['criteria']
  acceptance: Experiment['criteria']
  selection?: string[]
}

function initial({ opts, ws }: Input, view: View) {
  return ProjectSchema.parse({
    name: ws.info.engine === 'unity' ? 'Unity' : 'Web',
    goal: opts.goal,
    style: {
      name: '沿用现有设计',
      version: 1,
      brief: '保留项目既有风格和信息层级。',
      rules: ['保留关键操作与可读性'],
    },
    editable: ws.editable,
    scenarios: [{ ...view, state: opts.state, steps: [{ id: '首屏' }] }],
    max_rounds: opts.rounds,
    patience: opts.patience,
    max_p95_ms: opts.maxP95Ms,
  })
}

function projectView(input: Input) {
  const { opts, recipe } = input
  if (recipe) {
    const { steps, state, ...view } = recipe.scenarios[0]
    return view
  }
  return ViewSchema.parse({
    id: '主视口',
    path: opts.entry,
    width: opts.width ?? 1280,
    height: opts.height ?? 720,
    reduced_motion: opts.reducedMotion,
    muted: opts.muted,
  })
}

// The planner may collect information and choose the next action at any time.
// Only a measured experiment can publish a game. Within it, the candidate
// author can investigate again but cannot rewrite its own acceptance contract.
class Workbench {
  private readonly ctl: Controller
  private readonly journey = new Journey()
  private readonly view: View
  private readonly fieldwork: Fieldwork
  private readonly art: ArtDirector
  private readonly reports: Report[] = []
  private get instructions() {
    return this.ctl.current.guidance ?? []
  }
  private readonly request: string
  private readonly rounds: number
  private project: Project
  private designed = false
  private generated = false
  private calls = 0
  private repairedRoute = false
  // A request to fix the test plan can outlive the editor's draft. Keep an
  // in-memory link to the exact proposed source only until the next experiment.
  private recheck?: {
    coverageOnly?: boolean
    plan: ExperimentPlan
    files: Sources
    guidance?: string[]
    answers: number
    active?: string
  }
  private canRecheck = false
  private compact = false
  private async withSmallerContext<T>(send: () => Promise<T>) {
    try {
      return await send()
    } catch (error) {
      if (this.compact || !(error instanceof ModelFailure && error.compact)) throw error
      this.input.deps.signal?.throwIfAborted()
      this.compact = true
      this.input.deps.log(
        error.kind === 'transient'
          ? '模型长时间没有回应，我会减少重复画面和历史内容，保留原来的目标和验收要求再试一次。'
          : '这一步内容过长，正在精简历史、分段读文件，保留任务目标和全部验收要求。',
      )
      return send()
    }
  }
  private board = emptyBoard()
  private audited = false
  private productionBudget(calls = 1) {
    return (
      this.callLimit - this.calls >= calls &&
      (resourceSession.getStore()?.remaining?.() ?? Infinity) >= calls &&
      performance.now() < this.input.deadline + this.ctl.waitMs
    )
  }
  private readonly audit: NonNullable<Planner['auditProduction']> = async (kind, data, images) => {
    const { deps } = this.input
    await this.ctl.boundary()
    if (!deps.planner.auditProduction) throw Error('当前模型没有制作评审能力。')
    if (!this.productionBudget()) throw Error('制作评审预算不足，留待继续。')
    this.calls++
    const label = kind === 'design' ? '独立核对需求、规模与制作计划' : '核对实机结果、内容差异和玩法实现'
    this.ctl.event(label)
    deps.log('创造 · ' + label)
    return deps.planner.auditProduction(kind, data, images)
  }

  private async planProduction(design?: Design) {
    const { ws, deps } = this.input
    const current = this.project.production
    const wf = this.ctl.current
    const decisions = [
      ...new Set([
        ...(current?.decisions ?? []),
        ...(current && current.request !== this.request ? [this.request] : []),
        ...wf.answers.map((a) => a.question.prompt + '：' + a.answer),
        ...this.instructions,
      ]),
    ]
    if (!design && current && this.audited && isDeepStrictEqual(decisions, current.decisions)) return true
    try {
      if (!current && !design) throw Error('先提交完整的 production 策划、内容清单与阶段依赖。')
      const p = design ? proposeDesign(current, design, this.request, decisions) : { ...current!, decisions }
      if (
        p.design.architecture?.modules.some(
          (m) => m.kit && (ws.info.engine !== 'web' || (!ws.autonomous && !ws.catalog.includes(m.path))),
        )
      )
        throw Error('自动模块仅用于允许新建文件的 Web 创造任务。')
      const { board, guards } = restoreProduction(p, this.project)
      await auditDesign(this.audit, p, deps.references ?? [], deps.conversation)
      if (deps.hasSteering?.()) return false
      const style =
        !this.input.recipe && !this.designed && !p.proofs.length && !this.input.lock
          ? { ...this.project.style, name: p.design.title, brief: p.design.presentation }
          : this.project.style
      this.project = ProjectSchema.parse({ ...this.project, style, name: p.design.title, production: p })
      this.board = board
      this.ctl.production(p, board)
      this.ctl.contract(guards)
      this.audited = true
      deps.log(
        '创造 · ' +
          p.design.title +
          ' · ' +
          p.design.items.length +
          ' 项承诺，' +
          p.design.stages.length +
          ' 个阶段，已验收 ' +
          p.proofs.length +
          ' 个',
      )
    } catch (error) {
      deps.signal?.throwIfAborted()
      this.audited = false
      const result =
        '制作计划待补充：' + (error instanceof Error ? error.message : String(error)).slice(0, 1200)
      this.blocked(result)
      return false
    }
    await save(join(ws.output, 'project.json'), this.project)
    return true
  }
  private get blankEntry() {
    return (
      !!this.input.opts.create &&
      !this.project.production?.proofs.length &&
      this.input.ws.isBlankWeb(this.files)
    )
  }
  private get preview() {
    const { deps } = this.input
    return (
      !!this.rounds &&
      this.policy !== 'plan' &&
      deps.visualReview === 'preview' &&
      deps.policy?.writeMode !== 'direct'
    )
  }
  private get canGenerate() {
    const { deps } = this.input
    return (
      !!deps.model.concept &&
      !this.generated &&
      !!this.rounds &&
      this.policy !== 'plan' &&
      allowsConcept(deps.imageMode, [this.request, this.feedback()].join('\n'))
    )
  }
  private get callLimit() {
    return this.input.deps.policy?.maxCalls ?? 80
  }
  private updateBoard(change: Parameters<typeof revise>[1]) {
    try {
      if (this.input.opts.create && (change.agenda || change.diagnosis))
        throw Error('创造模式用 production.items 和 stages 统一管理承诺，不另设 agenda、diagnosis。')
      const board = revise(this.board, change)
      if (board !== this.board) {
        this.board = board
        this.ctl.decisions(board, this.ctl.current.method)
      }
      return true
    } catch (err) {
      this.blocked('计划未生效：' + String(err).slice(0, 400))
      return false
    }
  }
  private lastRequest = ''
  private blockers = new Map<string, number>()
  // Different titles / wording can conceal the same rejected precondition.
  // Retain the precise rejection for the next decision, and don't spend the
  // entire production budget on an experiment the host cannot even start.
  private blocked(result: string) {
    this.input.deps.log(result)
    this.saveReport({ result })
    this.ctl.event(result)
    const count = (this.blockers.get(result) ?? 0) + 1
    this.blockers.set(result, count)
    if (count >= 3) throw Error('同一条件已连续阻止实验 3 次，保留已有进度。' + result)
  }
  private duplicates = 0
  private files: Sources = {}
  private previousDraft?: DesignDraft
  private readonly sources: ProjectSources
  private get policy() {
    return this.ctl.current.strategy
  }
  constructor(private readonly input: Input) {
    const { deps, opts, ws, recipe, browser } = input
    this.ctl = deps.controller ?? new Controller(deps.signal ?? new AbortController().signal, () => {})
    if (this.ctl.current.board) this.board = settle(this.ctl.current.board, false)
    this.sources = new ProjectSources(ws)
    this.view = projectView(input)
    this.project = recipe ? { ...recipe } : initial(input, this.view)
    if (opts.create) {
      const p = this.ctl.current.production ?? this.project.production
      if (p) {
        const { board, guards } = restoreProduction(p, this.project)
        this.project.production = p
        this.board = board
        this.ctl.production(p, board)
        this.ctl.contract(guards)
      }
    } else {
      const accepted = replayContract(this.project, deps.agreement)
      if (accepted) {
        const { guards, unfinished } = this.ctl.current
        const inherited = guards ? combineCriteria(accepted, guards, [], false) : accepted
        validateCriteria(inherited, this.project)
        this.ctl.contract(CriteriaSchema.parse(inherited), unfinished)
      }
    }
    this.rounds = opts.rounds ?? this.project.max_rounds
    this.request = [opts.goal, opts.feedback].filter(Boolean).join('\n') || this.project.goal
    const spent = this.ctl.current.usage ?? usage(playModeFor(opts.playMode, opts.feedback ?? opts.goal))
    this.fieldwork = new Fieldwork(input, this.ctl, this.view, this.sources, spent)
    this.art = new ArtDirector(deps, ws, browser, !!recipe, () => this.fieldwork.investigator.inspected)
  }
  private checkProgress(request: unknown) {
    const token = JSON.stringify(request)
    this.duplicates = token === this.lastRequest ? this.duplicates + 1 : 0
    this.lastRequest = token
    if (this.duplicates >= 2)
      throw Error('连续重复相同调用，已停止以避免浪费额度。请核对文件范围、测试入口或补充要求。')
  }
  private saveReport(r: Report) {
    this.reports.push(r)
    if (this.reports.length > 10) this.reports.shift()
  }
  // Consume each batch's images once. A later text result in that batch must
  // neither hide an earlier observation nor re-send a stale picture next turn.
  private takeImages() {
    const images = this.reports.flatMap((report) => report.images ?? [])
    for (const report of this.reports) delete report.images
    return [...new Set(images)].slice(-8)
  }
  private context(evidence?: Evidence, criteria?: Experiment['criteria']) {
    const { deps, lock, opts } = this.input
    const wf = this.ctl.current
    const latest = [
      this.request,
      readyNodes(this.board)[0]?.title,
      ...this.instructions,
      ...wf.answers.slice(-3).map((x) => x.answer),
    ].join('\n')
    const recipe = this.project
    const focus = this.board.active
      ? [this.board.active]
      : readyNodes(this.board)
          .slice(0, 3)
          .map((n) => n.id)
    const producing = opts.create ? recipe.production : undefined
    const hints = recall(deps.experience ?? [], this.input.ws.info.engine, [
      ...(evidence?.issues.map((i) => i.kind) ?? []),
      ...(criteria?.targets.map((t) => t.metric) ?? []),
      ...(criteria?.visual ? ['visual'] : []),
    ])
    if (hints.length) deps.recalled?.(hints)
    return {
      ...(this.compact && {
        compact: '精简模式：长文件按片段读取，每次只提交一小步。不复述背景，不要长篇重写。',
      }),
      observedPatterns: hints,
      methodInventory:
        !evidence && deps.experience
          ? patterns(deps.experience)
              .slice(0, 12)
              .map(({ engine, topic, method, verified, missed, regressed }) => ({
                engine,
                topic,
                method,
                verified,
                missed,
                regressed,
              }))
          : undefined,
      retainedCriteria: producing ? undefined : wf.guards,
      production: producing && productView(producing, focus),
      capacity: opts.create
        ? {
            routesLeft: 20 - recipe.scenarios.length,
            checksLeft: 96 - (wf.guards?.targets.length ?? 0),
            filesLeft: 64 - recipe.editable.length,
            bytesLeft:
              agentFileLimit - Object.values(this.files).reduce((n, v) => n + Buffer.byteLength(v), 0),
          }
        : undefined,
      unfinished: wf.unfinished,
      request: this.request,
      strategy: this.policy,
      newGuidance: this.instructions,
      answers: wf.answers.map(({ question: q, answer }) => ({ question: q.prompt, answer })),
      constraints: {
        create: opts.create,
        blankEntry: this.blankEntry,
        newModules: opts.create && this.input.ws.autonomous && this.input.ws.info.engine === 'web',
        styleLocked: lock,
        design: opts.design,
        rounds: this.rounds,
        images: deps.imageMode,
        scope: deps.profile?.visualScope,
        artDefault: deps.profile?.visualDefault,
        hasReference: !!recipe.style.reference,
        artworkKind: recipe.style.artworkKind,
        designTarget: recipe.style.blueprint?.frame,
        ...(this.previousDraft &&
          !this.journey.used &&
          !this.designed &&
          !this.generated && {
            repairDraft: {
              frame: this.previousDraft.frame,
              files: [...new Set(this.previousDraft.edits.map((e) => e.path))],
              repairs: this.previousDraft.repairs,
              scope: this.previousDraft.scope,
            },
          }),
        canDesign: !lock && !this.designed && !this.generated,
        visualReview: this.preview ? 'preview' : 'blind',
        canReview: !this.preview && this.fieldwork.canReview,
        canGenerate: this.canGenerate,
        planningOnly: this.policy === 'plan',
        canAsk: !!deps.controller && this.policy !== 'direct' && wf.answers.length < 24,
      },
      known: relevant(wf.knowledge, latest),
      confirmedRules: selectLessons(deps.lessons ?? [], latest),
      focus: deps.focus ? '第一张图：' + deps.focus.description : undefined,
      userReferences: deps.references?.length
        ? (deps.focus ? '标注图后面的 ' : '最前面的 ') +
          deps.references.length +
          ' 张是本次用户附图。按需求参考，不能作为项目现状、实测或验收证据。'
        : undefined,
      conversation: this.compact
        ? deps.conversation
            ?.slice(-2)
            .map((t) => ({ ...t, message: t.message.slice(-1000), reply: t.reply?.slice(0, 700) }))
        : deps.conversation,
      project: {
        engine: this.input.ws.info.engine,
        version: this.input.ws.info.version,
        availableScenes: this.input.ws.info.scenes.slice(0, 40),
        name: recipe.name,
        originalGoal: recipe.goal,
        preferences: this.input.notes,
        style: bounded(recipe.style, 1800),
        scenes: bounded(producing ? compactRoutes(recipe) : recipe.scenarios, producing ? 3600 : 9000),
        checks: bounded(recipe.checks, 2400),
        totalFiles: this.input.ws.catalog.length,
        files: this.sources.list(this.files).slice(0, this.compact ? 60 : 300),
        scouted: recipe.notebook?.scouted,
        play: this.fieldwork.tester.budget,
        priorRouteLabels: this.fieldwork.tester.budget.searches
          ? wf.trails?.map((t) => t.label).slice(-4)
          : undefined,
        testedRoutes: [...this.fieldwork.investigator.routes.keys()],
      },
      progress: wf.steps
        .slice(producing ? -5 : -18)
        .map((s) => ({ title: s.title, tool: s.tool, status: s.status, result: s.result?.slice(0, 240) })),
      findings: bounded(
        this.reports
          .slice(-5)
          .map(({ images, ...rest }) => rest)
          .reverse(),
        this.compact ? 6400 : 20000,
      ),
      board: this.board,
      readyGoals: readyNodes(this.board).map((n) => n.id),
      stages: producing ? undefined : this.journey.stages.slice(-8),
      activeGoal:
        this.board.nodes.find((n) => n.id === this.board.active)?.title ?? readyNodes(this.board)[0]?.title,
      remainingRounds: this.rounds - this.journey.used,
      remainingDecisions: this.callLimit - this.calls,
      remainingModelCalls: resourceSession.getStore()?.remaining?.(),
      remainingSeconds: Number.isFinite(this.input.deadline)
        ? Math.max(0, Math.round((this.input.deadline + this.ctl.waitMs - performance.now()) / 1000))
        : undefined,
    }
  }
  private steer(stage: string) {
    const directions = this.input.deps.steer?.(stage) ?? []
    if (directions.length) {
      this.lastRequest = ''
      this.blockers.clear()
      this.ctl.guide(directions)
      for (const text of directions) this.fieldwork.tester.steer(this.input.opts.playMode, text)
    }
    return directions
  }
  private async before(stage: string) {
    const { deadline } = this.input
    await this.ctl.boundary()
    if (performance.now() >= deadline + this.ctl.waitMs) throw Error('已到时间预算，保留最近的有效版本。')
    this.steer(stage)
    if (++this.calls > this.callLimit) throw Error('已达到本次规划预算，避免无效循环。可从当前进度继续。')
  }
  private async ask(a: Extract<Action, { tool: 'ask' }>): Promise<Report> {
    const { deps } = this.input
    const { answers } = this.ctl.current
    if (!deps.controller || this.policy === 'direct' || answers.length >= 24)
      throw Error('请根据已有信息自行选择，不再提问。')
    if (answers.some((v) => v.question.prompt === a.prompt)) throw Error('该问题已经回答，使用已有决策。')
    const answer = await this.ctl.ask({
      prompt: a.prompt,
      reason: a.reason,
      options: a.options,
      recommended: a.recommended < a.options.length ? a.recommended : -1,
    })
    return { result: '收到回答：' + answer }
  }
  private async design(): Promise<Report> {
    const { deps, lock, ws, recipe } = this.input
    if (lock || this.designed || this.generated) throw Error('当前方向已锁定或本轮已定稿，请复用。')
    const info = await this.fieldwork.investigator.inspect()
    const plan = await deps.model.direct(
      this.view,
      info,
      join(ws.output, 'start.png'),
      this.request,
      Object.fromEntries(
        Object.entries(this.files).map(([p, v]) => [
          p,
          v.slice(0, Math.min(14000, Math.floor(90000 / Math.max(1, ws.editable.length)))),
        ]),
      ),
      this.project.scenarios[0].state,
      [this.input.notes, this.feedback()].filter(Boolean).join('\n'),
    )
    const style = {
      ...plan.style,
      version: recipe ? (recipe.style.version ?? 1) + 1 : 1,
      reference: null,
      artwork: undefined,
      artworkKind: undefined,
      blueprint: undefined,
    }
    this.project = ProjectSchema.parse({
      ...this.project,
      ...(!this.input.opts.create &&
        !recipe &&
        !this.journey.stages.length && {
          name: plan.name,
          scenarios: plan.scenarios,
          checks: plan.checks,
          questions: plan.questions,
        }),
      style,
    })
    this.designed = true
    return { result: '已定稿 · ' + style.name, data: style.brief }
  }
  private feedback() {
    return [
      this.input.opts.feedback,
      ...this.instructions,
      ...this.ctl.current.answers.map(({ question, answer }) => question.prompt + ' → ' + answer),
    ]
      .filter(Boolean)
      .join('\n')
  }
  private async investigate(
    a: Exclude<Action, Experiment | { tool: 'finish' }>,
    files = this.files,
  ): Promise<Report> {
    switch (a.tool) {
      case 'ask':
        return this.ask(a)
      case 'consult': {
        if (!this.input.opts.create) throw Error('仅创造模式提供制作档案。')
        const data = consult(this.project, a.section, a.query, a.offset)
        return { result: '制作档案 · ' + a.section + ' · ' + data.page.length + ' 字符', data }
      }
      case 'analyze': {
        const { analyze } = await import('./analysis.js')
        const summaries = []
        for (const path of new Set(a.paths))
          summaries.push(analyze(path, await this.sources.read(path, files)))
        return {
          result: '静态检查 · ' + summaries.length + ' 个授权文件（未执行项目代码）',
          data: bounded(summaries, 8000),
        }
      }
      case 'read': {
        const file = await this.sources.read(a.path, files)
        const start = a.offset ?? 0
        const text = file.slice(start, start + 11000)
        const next = start + text.length
        return {
          result:
            a.path +
            ' · ' +
            text.length +
            ' 字符（起点 ' +
            start +
            '，共 ' +
            file.length +
            (next < file.length ? '，下段 offset=' + next : '') +
            '）',
          data: text,
        }
      }
      case 'search': {
        const data = await this.sources.search(a.query, files, a.offset)
        const { hits } = data
        return { result: '匹配 ' + hits.length + ' 处（最多展示 16 处）', data }
      }
      case 'inspect':
      case 'play':
      case 'review':
        if (a.tool === 'review' && this.preview)
          throw Error('用户希望先看实机版，请用 experiment 直接验证，不做主观评分。')
        return this.fieldwork.observe(a, this.project, this.files)
      case 'design':
        return this.design()
      case 'concept': {
        if (!this.canGenerate) throw Error('当前不允许生图或本轮已尝试。')
        await this.fieldwork.investigator.inspect()
        this.generated = true
        const scope = this.input.deps.profile?.visualScope ?? this.input.deps.profile?.visualDefault
        await this.art.prepare(this.project, [this.request, this.feedback()].join('\n'), {
          requested: true,
          scope,
          required: scope === 'large',
          illustration: a.illustration ?? scope === 'large',
          brief: this.request,
        })
        return {
          result: this.art.blocked ?? (this.project.style.reference ? '参考图就绪' : '未生成新参考图'),
        }
      }
    }
  }
  private async use(id: string, a: Exclude<Action, Experiment | { tool: 'finish' }>, files?: Sources) {
    if (!(await this.ctl.start(id))) return true
    if (this.input.deps.hasSteering?.()) {
      this.ctl.complete(id, '已收到新要求，调整计划')
      return false
    }
    this.input.deps.log('Agent · ' + a.title)
    try {
      const report = await this.investigate(a, files)
      this.saveReport(report)
      this.ctl.complete(id, report.result)
    } catch (e) {
      this.input.deps.signal?.throwIfAborted()
      const result = (e instanceof Error ? e.message : String(e)).slice(0, 450)
      this.ctl.complete(id, result, true)
      this.saveReport({ result: a.title + '：' + result })
      if (!a.optional) return false
    }
    return true
  }
  private async prepare(action: Experiment): Promise<ExperimentPlan> {
    const { opts, notes, lock } = this.input
    const board = activate(this.board, action.title, action.goalId)
    const { criteria } = action
    if (opts.create && (!this.project.production || !board.active || !this.audited))
      throw Error('尚未核准制作计划。')
    if (
      opts.create &&
      criteria.targets.some((t) => (t.step === '*' && t.metric !== 'p95') || t.scenario === '*')
    )
      throw Error('制作阶段请逐项指定具体场景和步骤。')
    const limited =
      !!action.limitQuote &&
      [this.request, ...this.instructions, ...this.ctl.current.answers.map((a) => a.answer)].some((text) =>
        text.includes(action.limitQuote!),
      )
    const approach = resolveMethod(
      opts.create ? { edit: 'file', ...action.method } : action.method,
      this.input.deps.profile,
      !criteria.visual && this.blankEntry ? 'initial' : criteria.visual,
      lock,
      limited,
    )
    const { guards, unfinished } = this.ctl.current
    const combine = (prior?: Experiment['criteria']) =>
      CriteriaSchema.parse(
        combineCriteria(
          prior,
          criteria,
          this.project.scenarios.map((s) => s.id),
          !!(action.scenes.length || action.reuse.length),
        ),
      )
    const acceptance = combine(guards)
    const objective = combine(unfinished?.criteria)
    if (unfinished?.visualChange && approach.visualScope !== 'large') approach.visualScope = 'balanced'
    if (this.policy === 'plan') throw Error('只规划模式不能进入开发实验，请用 finish 给出方案。')
    if (!criteria.visual && !criteria.targets.length)
      throw Error('非视觉实验缺少可实测目标，请补齐场景和目标。')
    if (
      approach.method.assets === 'backdrop' &&
      (!this.canGenerate ||
        !this.project.style.blueprint ||
        !this.project.style.reference ||
        !this.input.deps.model.backdrop ||
        this.input.ws.info.engine !== 'web' ||
        approach.method.art === 'redirect' ||
        opts.design === 'reset')
    )
      throw Error('补全场景必须有已核验的原设计稿和生图权限。新方向请用 illustration，已有素材请用 reuse。')
    if (approach.method.assets === 'illustration' && !this.project.style.artwork && !this.canGenerate)
      throw Error('当前没有可用的独立插画，也不能发起新的生图。请选择 reuse 或说明缺口。')
    if (((this.rounds && opts.design === 'reset') || approach.method.art === 'redirect') && !this.designed)
      await this.design()
    const added = action.scenes.map((spec) =>
      this.fieldwork.investigator.scene(
        spec,
        this.project,
        false,
        !!opts.create && this.input.ws.info.engine === 'web',
      ),
    )
    for (const id of action.reuse) {
      const route = this.fieldwork.investigator.routes.get(id)
      if (!route) throw Error('请先试玩或显式定义新场景：' + id)
      added.push(route)
    }
    const project = ProjectSchema.parse({
      ...this.project,
      scenarios: [...this.project.scenarios, ...added],
      goal: opts.goal ?? this.project.goal,
      max_rounds: this.rounds,
      patience: opts.stopAfter ?? this.project.patience,
      notebook: {
        preferences: notes,
        locked: lock,
        scouted: !!this.project.notebook?.scouted || this.fieldwork.investigator.seen,
      },
    })
    if (this.input.ws.info.engine === 'unity' && acceptance.targets.some((t) => t.metric === 'p95'))
      throw Error('Unity 未测帧时，不能约定 P95 指标。')
    validateCriteria(acceptance, project)
    const productionStage = opts.create
      ? stageGate(
          project,
          this.project,
          board.active!,
          criteria,
          action.coverage,
          this.audit,
          this.input.ws.output,
        )
      : undefined
    if (
      criteria.visual &&
      action.designFrame &&
      !(productionStage?.previous ?? project).scenarios.some(
        (s) =>
          s.id === action.designFrame!.scenario && s.steps.some((p) => p.id === action.designFrame!.step),
      )
    )
      throw Error(
        productionStage
          ? '视觉对照须指定已有实机步骤；新界面用玩法路线和制作评审核验。'
          : '设计稿要对应可复测的场景和步骤。请从现有场景或本次新增回放中选取 designFrame。',
      )
    const selection = action.files?.length ? [...new Set(action.files)] : undefined
    if (opts.create && selection) this.input.ws.reserveModules(selection)
    const files = { ...this.files, ...(await this.sources.resolve(selection, this.files)) }
    this.selected(files, selection)
    if (this.input.ws.autonomous) {
      const names = this.input.ws.selectFiles(files)
      project.editable = this.input.ws.retainedFiles
      this.files = files
      this.input.deps.log('自主定位 · ' + names.join('、'))
    }
    this.project = project
    this.board = board
    this.ctl.decisions(board, approach.method)
    return { action, objective, acceptance, approach, selection, productionStage }
  }
  private selected(files: Sources, selection?: string[]) {
    if (!selection) return files
    return Object.fromEntries(
      selection.map((name) => {
        if (!Object.hasOwn(files, name)) throw Error('文件未授权：' + name)
        return [name, files[name]]
      }),
    )
  }
  private proposalImages(
    shots: Awaited<ReturnType<typeof editorShots>>,
    art: string[],
    recent: string[],
    repair?: string,
  ) {
    const focus = this.input.deps.focus
    const fixed = [...(focus ? [focus.image] : []), ...(this.input.deps.references ?? []), ...recent]
    const repairImage = repair && fixed.length + art.length < 9 ? fixed.push(repair) : undefined
    // Keep the illustration and design reference last even when the evidence
    // has more frames than the model input permits.
    const count = Math.min(this.compact ? 3 : 8, 10 - fixed.length - art.length, shots.length)
    const selected = Array.from(
      { length: count },
      (_, i) => shots[Math.round((i * (shots.length - 1)) / Math.max(1, count - 1))],
    )
    return {
      pictures: [...fixed, ...selected.map((s) => s.image), ...art],
      repairImage,
      gameScreens: selected.map(({ frames }, i) => ({ imageNumber: fixed.length + i + 1, frames })),
    }
  }
  private retryCoveredEdit(
    plan: ExperimentPlan,
    project: Project,
    baseline: Evidence,
    files: Sources,
  ): Proposal | undefined {
    const prior = this.recheck
    this.recheck = undefined
    const last = this.journey.rounds.at(-1)
    const wf = this.ctl.current
    if (
      !prior ||
      last?.decision !== 'rejected' ||
      !last.edits.length ||
      last.prototype ||
      last.parent !== this.journey.best ||
      this.policy === 'plan' ||
      prior.active !== this.board.active ||
      prior.guidance !== wf.guidance ||
      prior.answers !== wf.answers.length ||
      !isDeepStrictEqual(prior.files, files) ||
      !isDeepStrictEqual(prior.plan.approach.method, plan.approach.method) ||
      last.edits.some((e) => plan.selection && !plan.selection.includes(e.path))
    )
      return
    if (
      prior.coverageOnly &&
      last.gate === 'repeat' &&
      plan.productionStage &&
      isDeepStrictEqual(
        prior.plan.productionStage?.previous.production?.design,
        project.production?.design,
      ) &&
      !isDeepStrictEqual(
        [prior.plan.action.scenes, prior.plan.action.criteria, prior.plan.action.coverage],
        [plan.action.scenes, plan.action.criteria, plan.action.coverage],
      )
    ) {
      this.input.deps.log('补充实测证据：用原候选重试新路线，不重复生成工程。')
      return { edits: structuredClone(last.edits), hypothesis: last.hypothesis, refinement: last.refinement }
    }
    // A visual proposal may have passed every guard but affected a screen
    // outside the original route. Re-run only after the same goal actually
    // gains a new, working route. A changed source, method or direction
    // requires a new proposal; no previous screenshots count as a pass.
    if (last.gate === 'visual') {
      if (
        last.errors.length ||
        !prior.plan.objective.visual ||
        !plan.action.criteria.visual ||
        (!prior.active && prior.plan.action.title !== plan.action.title) ||
        baseline.captures.length <= last.captures.length ||
        !last.captures.every((c, i) => c.scenario === baseline.captures[i].scenario)
      )
        return
      this.input.deps.log('已补上原来没看到的画面。沿用上次改动，重新试玩新旧路线。')
      return { edits: structuredClone(last.edits), hypothesis: last.hypothesis, refinement: last.refinement }
    }
    if (
      plan.acceptance.visual ||
      last.gate !== 'replay' ||
      !last.stateConflicts?.length ||
      last.errors.length !== last.stateConflicts.length
    )
      return
    // An identical reading in two scenarios isn't permission. The new plan
    // must explicitly require the same exact value at EACH conflicting step.
    for (const { scenario, step, keys } of last.stateConflicts) {
      for (const key of keys) {
        const added = plan.action.criteria.targets.find(
          (t) =>
            t.scenario === scenario &&
            t.step === step &&
            t.metric === 'state' &&
            t.key === key &&
            t.op === 'eq',
        )
        if (
          !added ||
          !prior.plan.objective.targets.some(
            (t) => t.metric === 'state' && t.key === key && t.op === 'eq' && t.value === added.value,
          )
        )
          return
      }
    }
    // Old evidence can rule out a retry, never authorize delivery. The regular
    // transaction below will launch the game again and repeat every check.
    const preview = evaluate(project, last.captures, baseline, plan.acceptance, plan.objective)
    if (regression(baseline, preview) || preview.issues.some((i) => i.kind.startsWith('target:'))) return
    this.input.deps.log('已补齐旧路线的数值目标。复用上次改动，重新实测所有路线。')
    return { edits: structuredClone(last.edits), hypothesis: last.hypothesis, refinement: '' }
  }
  private async propose(
    plan: ExperimentPlan,
    project: Project,
    evidence: Evidence,
    files: Sources,
    history: Record<string, unknown>[],
    availableRounds: number,
    repair?: Proposal['edits'],
    repairScreen?: string,
  ): Promise<Proposal> {
    const { deps, ws } = this.input
    const { action, approach, selection, objective, acceptance } = plan
    this.files = files
    const retry = this.retryCoveredEdit(plan, project, evidence, files)
    const single = this.canRecheck
    this.canRecheck = false
    if (retry) return retry
    const modules =
      plan.productionStage && project.production
        ? selectedKits(project.production.design, selection, files)
        : []
    const drafts = new Drafts(this.selected(files, selection), approach.method.edit === 'file')
    const prior = this.previousDraft
    const continuing =
      !repair?.length &&
      prior &&
      !this.journey.used &&
      objective.visual &&
      !this.designed &&
      !this.generated &&
      approach.visualScope === prior.scope &&
      project.style.artwork === prior.artwork &&
      isDeepStrictEqual(prior.frame, action.designFrame ?? project.style.blueprint?.frame)
    if (continuing) {
      // An optional named overlay, not the editor's active files. The model must
      // explicitly select it and resubmit a proposal under the new file grant.
      drafts.recover(prior.edits)
      if (drafts.summary.repair) deps.log('上次的返修稿已就绪，可接着修改。验收会从头复测。')
    }
    if (repair?.length) drafts.recover(repair)
    const designRepairs =
      drafts.summary.repair && (continuing ? prior.repairs : history.at(-1)?.designRepairs)
    const lastScreen =
      objective.visual && drafts.summary.repair && repairScreen
        ? imagesFor(ws.output, [{ image: repairScreen }], null)[0]
        : undefined
    let corrections = 0
    const material = project.style.artwork ? [{ image: project.style.artwork }] : []
    const shots = objective.visual
      ? await editorShots(
          ws.output,
          evidence,
          deps.signal,
          action.designFrame ?? project.style.blueprint?.frame,
        )
      : []
    const art = objective.visual ? imagesFor(ws.output, material, project.style.reference) : []
    const diagnosis = String(evidence.visual.summary ?? '')
    for (;;) {
      if (plan.productionStage && !this.productionBudget(2))
        return { edits: [], hypothesis: '剩余额度不足以同时制作和验收，保留已通过的阶段。', refinement: '' }
      await this.before('方案调整')
      if (this.policy === 'plan')
        return { edits: [], hypothesis: '收到只规划引导，停止试改。', refinement: '' }
      const recent = this.takeImages().slice(-2)
      const { decision, partial, data } = await this.withSmallerContext(async () => {
        const { pictures, gameScreens, repairImage } = this.proposalImages(shots, art, recent, lastScreen)
        const view = editorView(drafts.files, this.compact ? 16000 : undefined)
        const partial = new Set(Object.keys(view.partialFiles))
        const data = {
          ...this.context(evidence, objective),
          brief: action.brief,
          coverage: action.coverage,
          ...(plan.productionStage && { stageRoutes: action.scenes, autoModules: modules }),
          gameScreens,
          repairImage,
          designFrame: action.designFrame ?? project.style.blueprint?.frame,
          referenceImage: project.style.reference && art.length ? pictures.length : undefined,
          artworkImage:
            project.style.artwork && art.length
              ? pictures.length - Number(!!project.style.reference)
              : undefined,
          criteria: objective,
          retainedCriteria: plan.productionStage
            ? acceptance.targets.map((t) => [t.scenario, t.step, t.key, t.op, t.value, t.upper])
            : acceptance,
          ...view,
          drafts: drafts.summary,
          designRepairs,
          remainingRounds: availableRounds,
          method: approach.method,
          wholeFile: approach.method.edit === 'file',
          style: project.style,
          diagnosis,
          goals: bounded(evidence.issues, 4800),
          measurements: bounded(
            samples(
              plan.productionStage
                ? evidence.captures.filter(
                    (c, i) =>
                      !i ||
                      c.errors.length ||
                      objective.targets.some((t) => t.scenario === c.scenario) ||
                      evidence.issues.some((v) => v.scenario === c.scenario),
                  )
                : evidence.captures,
            ),
            this.compact ? 4200 : 10000,
          ),
          checks: project.checks,
          feedback: project.style.refinements.filter((s) => s.startsWith('玩家反馈：')).slice(-4),
          history: bounded(history.slice(-6).reverse(), this.compact ? 3600 : 10000),
          skillParameters: deps.profile?.instructions,
          roundLimit: this.rounds,
        }
        const decision = await deps.planner.trial(
          data,
          pictures,
          [this.request, ...this.instructions].join('\n'),
        )
        return { decision, partial, data }
      })
      await this.ctl.boundary()
      const step = decision.action
      if (deps.hasSteering?.()) return { hypothesis: '收到新引导，更新提案', edits: [], refinement: '' }
      if (!this.updateBoard(decision)) continue
      if (step.tool !== 'trial') this.checkProgress(step)
      this.ctl.learn(decision.knowledge.filter((f) => f.topic !== '经验'))
      if (step.tool === 'replan') {
        if (single && repair?.length) {
          const { guidance, answers } = this.ctl.current
          this.recheck = { plan, files, guidance, answers: answers.length, active: this.board.active }
        }
        return { hypothesis: step.title, edits: [], refinement: '', replan: step.gap }
      }
      if (step.tool === 'draft') {
        try {
          drafts.update(step.name, step.edits, step.from, partial)
          corrections = 0
          const result = '工作稿 · ' + step.name + ' · ' + step.title
          this.ctl.event(result)
          if (step.preview) {
            const scene = step.scene
              ? project.scenarios.find((s) => s.id === step.scene)
              : project.scenarios[0]
            if (!scene) throw Error('工作稿预览需指定已有验收场景。')
            const report = await this.fieldwork.preview(scene, drafts.changes(step.name), data.wholeFile)
            this.saveReport({ ...report, result: result + ' · ' + report.result })
          } else this.saveReport({ result })
        } catch (err) {
          deps.signal?.throwIfAborted()
          const reason = '工作稿：' + String(err).slice(0, 400)
          if (++corrections >= 3) return { hypothesis: reason, edits: [], refinement: '' }
          this.saveReport({ result: reason })
        }
        continue
      }
      if (step.tool === 'trial') {
        this.ctl.event([decision.reason, step.title].filter(Boolean).join(' · '))
        try {
          const proposal = drafts.proposal(step, availableRounds, partial)
          if (modules.length) scaffold(modules, proposal)
          await this.preflight(files, proposal)
          this.canRecheck = !proposal.prototype && !proposal.alternatives?.length
          return proposal
        } catch (error) {
          deps.signal?.throwIfAborted()
          const reason = String(error).slice(0, 480)
          if (++corrections >= 3)
            return { hypothesis: '没有把不完整的改动写入游戏。' + reason, edits: [], refinement: '' }
          deps.log('编辑预检 · ' + reason + ' 正在重新定位，不消耗试改轮数。')
          this.saveReport({ result: '修改尚未执行，请基于当前源码修正：' + reason })
          continue
        }
      }
      const [id] = this.ctl.plan(decision.reason, [step])
      const beforeAnswers = this.ctl.current.answers.length
      await this.use(id, step, { ...files, ...drafts.files })
      if (plan.productionStage && this.ctl.current.answers.length > beforeAnswers)
        return {
          hypothesis: step.title,
          edits: [],
          refinement: '',
          replan: '收到补充决策，重新核对制作计划与本阶段验收。',
        }
    }
  }
  private async preflight(files: Sources, proposal: Proposal) {
    for (const item of [proposal, ...(proposal.alternatives ?? [])]) {
      if (!item.edits.some((e) => /\.(?:m?js|ts|json)$/i.test(e.path))) continue
      const { patch } = await import('../core/edits.js')
      const { syntaxProblem } = await import('./analysis.js')
      const changes = patch(files, item.edits, true)
      for (const [path, text] of Object.entries(changes)) {
        const issue = syntaxProblem(path, text)
        if (issue && !syntaxProblem(path, files[path])) throw Error(path + ' 新增语法错误：' + issue)
      }
    }
  }
  private async experiment(plan: ExperimentPlan): Promise<Status | undefined> {
    const { deps, ws, browser, deadline, video, notes } = this.input
    const { action, approach, objective, acceptance: criteria } = plan
    const project = this.project
    const feedback = this.feedback()
    project.style.refinements = project.style.refinements.filter(
      (x) => !x.startsWith('长期偏好：') && !x.startsWith('玩家反馈：'),
    )
    if (notes) project.style.refinements.push('长期偏好：' + notes)
    if (feedback) project.style.refinements.push('玩家反馈：' + feedback.slice(-5000))
    const large = objective.visual && approach.visualScope === 'large'
    const wantsArtwork =
      approach.method.assets === 'illustration' ||
      approach.method.assets === 'backdrop' ||
      (large && ws.info.engine === 'web' && action.method?.assets === undefined)
    const first = project.scenarios[0]
    const designFrame = action.designFrame ??
      project.style.blueprint?.frame ?? { scenario: first.id, step: first.steps[0].id }
    const prepareDesign = async (baseline: Evidence) => {
      if (!this.canGenerate || this.art.blocked) return
      if (objective.visual && approach.method.assets === 'backdrop' && deps.imageMode !== 'always') {
        this.generated = true
        await this.art.completeBackground(project, [this.request, this.feedback()].join('\n'))
        return
      }
      const prior = project.style.blueprint?.frame
      const find = (position: typeof designFrame) =>
        baseline.captures
          .find((c) => c.scenario === position.scenario)
          ?.frames.find((f) => f.step === position.step)
      const capture = find(designFrame)
      const controls = (frame: typeof capture) => frame?.interaction?.controls.map((c) => c.key).sort()
      const oldControls = prior && controls(find(prior))
      const currentControls = controls(capture)
      // A new resolution or another route to the same menu does not justify
      // a second concept. A different game state should not inherit its layout.
      const newView = !!(
        large &&
        !this.input.lock &&
        action.designFrame &&
        prior &&
        !isDeepStrictEqual(prior, designFrame) &&
        !(oldControls?.length && isDeepStrictEqual(oldControls, currentControls))
      )
      const required = large && (!project.style.reference || newView)
      if (
        !required &&
        deps.imageMode !== 'always' &&
        !(objective.visual && wantsArtwork && !project.style.artwork && !project.style.reference)
      )
        return
      if (!capture) throw Error('本轮缺少用于设计的实机画面。请检查回放位置。')
      deps.log('先出设计稿 · ' + designFrame.scenario + ' / ' + designFrame.step)
      this.generated = true
      await this.art.prepare(project, [this.request, this.feedback()].join('\n'), {
        requested: true,
        required,
        illustration: wantsArtwork,
        scope: approach.visualScope,
        frame: designFrame,
        capture: capture.image,
        brief: [this.request, action.brief].join('\n').slice(-6000),
      })
    }
    const model = deps.model
    const session: Dependencies = {
      ...deps,
      productionStage: plan.productionStage,
      prepareDesign,
      designFrame,
      probeButton: (steps, reserve) => {
        const tester = this.fieldwork.tester
        const budget = tester.budget
        // Keep the last probe for the first candidate that passed design review.
        if (budget.probes <= Number(reserve) || steps > budget.probeSteps || deps.hasSteering?.())
          return false
        tester.probe(false, steps)
        return true
      },
      pendingReview:
        deps.pendingReview &&
        (async () => {
          const draft = await deps.pendingReview!()
          if (
            !draft ||
            this.instructions.length ||
            draft.proposal.edits.some((e) => plan.selection && !plan.selection.includes(e.path))
          )
            return
          return draft
        }),
      recoverRoute: plan.productionStage
        ? undefined
        : async (evidence) => {
            const remaining = resourceSession.getStore()?.remaining?.() ?? Infinity
            if (
              ws.info.engine !== 'web' ||
              !deps.planner.recoverClick ||
              this.repairedRoute ||
              this.calls >= this.callLimit - 1 ||
              remaining < 2 ||
              deps.hasSteering?.() ||
              performance.now() + 10000 >= deadline + this.ctl.waitMs
            )
              return
            const offer = missedClick(
              project,
              evidence,
              action.scenes.map((s) => s.id),
            )
            if (!offer) return
            await this.ctl.boundary()
            if (deps.hasSteering?.()) return
            this.calls++
            this.repairedRoute = true
            deps.log('新测试路线没有找到「' + offer.problem.step + '」。正在对照实机控件，不改验收目标。')
            const { selector } = await deps.planner.recoverClick({ task: action.brief, ...offer.problem })
            if (deps.hasSteering?.()) return
            const scenes = offer.repair(selector)
            if (scenes)
              this.ctl.event(
                '修正测试路径：' + offer.problem.missing + ' → ' + selector + '，重新回放并复测。',
              )
            return scenes
          },
      criteria,
      controller: this.ctl,
      objective,
      profile: { values: {}, instructions: [], ...deps.profile, visualScope: approach.visualScope },
      method: approach.method,
      adaptive: this.input.opts.stopAfter === undefined,
      steer: (stage) => this.steer(stage),
      model: {
        direct: model.direct.bind(model),
        review: model.review.bind(model),
        matchDesign: model.matchDesign?.bind(model),
        propose: (project, _, best, files, history, remaining, repair, repairScreen) =>
          this.propose(plan, project, best, files, history, remaining ?? this.rounds, repair, repairScreen),
      },
      boundary: async (stage, info) => {
        if (info) {
          if (info.accepted) {
            this.fieldwork.invalidate()
            this.reports.length = 0
          }
          this.ctl.event('第 ' + info.round + ' 轮 · ' + stage + (info.reason ? ' · ' + info.reason : ''))
        }
        await this.ctl.boundary()
      },
    }
    deps.log(
      '验收约定 · ' +
        (criteria.visual ? '画面对照＋' : '') +
        criteria.targets.length +
        ' 项专项指标 · ' +
        project.scenarios.length +
        ' 个场景',
    )
    if (criteria.targets.length)
      this.ctl.event(
        '本次验收：' +
          criteria.targets
            .map((t) =>
              [t.scenario, t.step, t.metric, t.key, t.op, t.value, t.upper]
                .filter((v) => v !== undefined && v !== '*')
                .join(' '),
            )
            .join('；'),
      )
    const journey = this.journey
    deps.log('阶段 ' + (journey.stages.length + 1) + ' · ' + action.title)
    const experiment = new Session(
      project,
      ws,
      this.files,
      browser,
      session,
      deadline,
      video,
      this.art,
      journey,
      action.title,
    )
    const status = await experiment.run()
    if (experiment.evidenceGap && this.canRecheck && plan.productionStage) {
      const { guidance, answers } = this.ctl.current
      this.recheck = {
        plan,
        files: this.files,
        guidance,
        answers: answers.length,
        active: this.board.active,
        coverageOnly: true,
      }
    }
    const done =
      status === 'passed' ||
      (!!plan.productionStage &&
        !!this.ctl.current.production?.proofs.some((s) => s.stage === this.board.active))
    this.board = settle(this.board, done)
    this.ctl.decisions(this.board, approach.method)
    if (!experiment.replanning && (status !== 'passed' || !pendingTitles(this.board).length)) return status
    if (journey.used >= this.rounds || performance.now() >= deadline + this.ctl.waitMs) {
      deps.log('已到共同预算，剩余目标：' + pendingTitles(this.board).join('、'))
      return 'partial'
    }
    this.project =
      plan.productionStage && !done
        ? { ...plan.productionStage.previous, editable: this.project.editable }
        : experiment.retained
    this.files = await ws.read(agentFileLimit)
    this.fieldwork.invalidate()
    this.reports.length = 0
    const result = experiment.replanning
      ? '返回规划：' + experiment.replanning
      : '当前阶段已通过，重新选择未完成目标。'
    this.saveReport({
      result,
      data: plan.productionStage
        ? { feedback: experiment.feedback }
        : { stage: journey.stages.at(-1), feedback: experiment.feedback },
    })
    this.ctl.event(result)
    return undefined
  }
  private async next() {
    await this.before('任务规划')
    const { deps } = this.input
    const fixed = [...(deps.focus ? [deps.focus.image] : []), ...(deps.references ?? [])]
    const latest = this.takeImages()
    const batch = await this.withSmallerContext(() =>
      deps.planner.plan(
        this.context(),
        [...fixed, ...(this.compact ? latest.slice(-3) : latest)].slice(0, 10),
      ),
    )
    await this.ctl.boundary()
    if (deps.hasSteering?.()) return
    this.checkProgress(batch.production ? [batch.production, batch.actions] : batch.actions)
    if (batch.actions.length > 1 && batch.actions.at(-1)?.tool === 'finish') {
      batch.actions.pop()
      this.saveReport({ result: '先查阅本批实际结果再交付。' })
    }
    if (batch.actions.slice(0, -1).some((a) => ['finish', 'experiment', 'ask'].includes(a.tool))) {
      this.saveReport({ result: 'ask / experiment / finish 只能放在批次末尾，请重新提交。' })
      return
    }
    if (!this.updateBoard(batch)) return
    if (
      this.input.opts.create &&
      (batch.production ||
        batch.actions.some((a) => a.tool === 'experiment' || (a.tool === 'finish' && a.complete)))
    ) {
      if (this.policy === 'grill' && !this.ctl.current.answers.length && deps.controller) {
        this.saveReport({ result: '先 ask 一个影响实际游戏设计的关键问题。' })
        return
      }
      if (!(await this.planProduction(batch.production))) return
    }
    this.ctl.learn(batch.knowledge)
    const ids = this.ctl.plan(
      batch.reason,
      batch.actions.map((a) => ({ ...a, optional: 'optional' in a && a.optional })),
    )
    for (const [n, a] of batch.actions.entries()) {
      await this.ctl.boundary()
      if (deps.hasSteering?.()) return
      const id = ids[n]
      if (a.tool !== 'experiment' && a.tool !== 'finish') {
        if (!(await this.use(id, a))) return
        continue
      }
      if (this.policy === 'grill' && !this.ctl.current.answers.length && deps.controller) {
        this.saveReport({ result: '深度 Grill 模式：先 ask 一个会影响方案的关键问题，等用户回答。' })
        return
      }
      if (a.tool === 'finish') {
        await this.ctl.start(id)
        if (this.input.opts.create && this.policy !== 'plan') {
          const message =
            '制作未完成：' +
            (pendingTitles(this.board).join('、') || '尚无完整实机验收') +
            (a.complete ? '' : '。' + a.reply)
          this.ctl.complete(id, message)
          deps.outcome?.(message)
          return 'partial' as const
        }
        if (this.journey.stages.length) {
          deps.log('未完成后续阶段：' + a.reply)
          this.ctl.complete(id, a.reply)
          return 'partial' as const
        }
        deps.outcome?.(a.reply)
        this.ctl.complete(id, this.policy === 'plan' ? '已交付方案' : '只读任务已结束')
        deps.log('Agent · 已交付，不生成游戏版本')
        return a.complete && (this.policy === 'plan' || !pendingTitles(this.board).length)
          ? ('passed' as const)
          : ('partial' as const)
      }
      let plan: ExperimentPlan
      try {
        plan = await this.prepare(a)
      } catch (error) {
        deps.signal?.throwIfAborted()
        const result = (error instanceof Error ? error.message : String(error)).slice(0, 500)
        this.blocked('实验尚未启动：' + result)
        return
      }
      this.blockers.clear()
      await this.ctl.start(id)
      try {
        const status = await this.experiment(plan)
        this.ctl.complete(
          id,
          status
            ? { passed: '完成验收', failed: '实验失败', partial: '部分完成，详见实测结果' }[status]
            : this.journey.stages.at(-1)?.status === 'passed'
              ? '本阶段通过，继续下一目标'
              : '已返回规划，保留有效进度',
          status === 'failed',
        )
        await this.ctl.boundary()
        return status
      } catch (error) {
        if (!deps.signal?.aborted) this.ctl.complete(id, '实验中断，可从保存点继续。', true)
        throw error
      }
    }
  }
  async run(): Promise<Status> {
    const { ws, opts, deps } = this.input
    const choice = strategyFor(deps.strategy, opts.feedback ?? opts.goal ?? '')
    await this.ctl.begin(this.request, !deps.controller && choice === 'auto' ? 'direct' : choice)
    const budget = this.fieldwork.tester.budget
    if (!this.ctl.current.usage) this.ctl.playUsage(usage(budget.mode))
    deps.log(
      '自主试玩 · ' +
        playModes[budget.mode][0] +
        ' · 剩余 ' +
        budget.searches +
        ' 个目标，' +
        budget.attempts +
        ' 次本地尝试（含复测） · 正式验收独立执行',
    )
    deps.log('Agent · 根据任务自主选择工具和验收目标')
    this.files = await ws.read(agentFileLimit)
    if (opts.config) {
      const style = this.project.style
      if (style.reference) style.reference = await copyReference(opts.config, style.reference, ws.output)
      if (style.artwork) style.artwork = await restoreArtwork(ws, dirname(opts.config), style.artwork)
      if (
        this.rounds &&
        this.policy !== 'plan' &&
        style.reference &&
        opts.design !== 'reset' &&
        deps.policy?.writeMode !== 'direct'
      )
        this.previousDraft = await deps.repairDraft?.(ws.digest)
    }
    for (;;) {
      if (opts.create && !this.productionBudget()) {
        deps.outcome?.(
          '本次制作预算已用完。待继续：' + (pendingTitles(this.board).join('、') || '策划与验收'),
        )
        return 'partial'
      }
      const result = await this.next()
      if (result) return result
    }
  }
}

export const runAgent = (input: Input) => new Workbench(input).run()
