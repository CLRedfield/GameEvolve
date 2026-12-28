import { Producer } from './producer.js'
import { ProducerBudget } from './producer-budget.js'
import { diagnose } from '../studio/inspect.js'
import { proveStage, verifyReading } from '../studio/delivery.js'
import {
  episodeSchema,
  stageLimit,
  finishEpisode,
  interruptEpisode,
  type Episode,
  type Proof,
} from '../studio/producer.js'
import { requestLimit } from '../messages.js'
import { ReferenceFiles, referencesSchema } from './references.js'
import { qualitySchema } from '../core/quality.js'
import { maintainProject } from './maintenance.js'
import { storage, inside } from '../storage/layout.js'
import { policies } from '../storage/policy.js'
import { checkoutDigest, digest, exportVersion, loadIndex, type Version } from '../storage/versions.js'
import { acquire } from '../storage/runtime.js'
import { deliverySchema, deliveryPlan, transfer } from '../storage/delivery.js'
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, resolve, dirname, isAbsolute, basename } from 'node:path'
import { z } from 'zod'
import { privateText } from '../adapters/project.js'
import { annotation } from '../annotation.js'
import { replacementSchema, type ArtworkInput } from '../studio/assets.js'
import { experimentSchema } from '../studio/balance.js'
import { inspectionSchema } from '../studio/health.js'
import { savedTourSchema } from '../studio/tours.js'
import type { Scenario } from '../browser/contracts.js'
import { revisionLabel, revisionRecord, type RevisionRecord } from '../studio/changes.js'
import { usageSchema } from '../storage/meter.js'
import { framePath } from '../report/results.js'
import { ledgerSchema, recordTrial, anonymous, suggestions } from './learning.js'
import { type Experience } from '../agent/experience.js'
import { lessonsFor, lessonSchema, noteSchema, type LessonInput } from '../agent/lessons.js'
import { Controller } from '../agent/control.js'
import { commandSchema, workflowSchema, type Command, type Strategy } from '../agent/contracts.js'
import { managed, outputFor, experiments, experimentName, run, TaskSchema, type Task } from '../engine.js'
import type { Job, Snapshot } from './shared.js'
import {
  advance,
  bookSchema,
  chain,
  current,
  manage,
  playable,
  restoreBooks,
  type Action,
} from '../routes.js'
import {
  restoreThreads,
  branchContext,
  snapshotOf,
  resumeOptionsSchema,
  type ResumeOptions,
} from './thread.js'
import { selectedFields } from '../model-controls.js'
import { adoptionPlan, archiveDigest, branchRun, pendingReview, repairDraft } from './fork.js'
import { defaults, validatePrefs, preferencesSchema, withDefaults, type Preferences } from './preferences.js'
import { changeStatsSchema } from '../core/changes.js'
import type { ConfirmImage } from '../core/contracts.js'
import {
  enqueue,
  revise,
  followup,
  finishInbox,
  messageSchema,
  type QueueMessage,
  type Revision,
} from './inbox.js'

const studies = {
  tours: z.array(savedTourSchema).max(24),
  experiments: z.array(experimentSchema).max(5),
  inspection: inspectionSchema,
}
const savedJob = z.object({
  producer: episodeSchema.optional().catch(undefined),
  replacement: replacementSchema.optional(),
  exportOnly: z.boolean().optional(),
  revision: revisionRecord.optional(),
  tours: studies.tours.optional().catch(undefined),
  experiments: studies.experiments.optional().catch(undefined),
  inspection: studies.inspection.optional().catch(undefined),
  firstPlayableAt: z.number().positive().optional(),
  usage: usageSchema.optional().catch(undefined),
  delivery: deliverySchema.optional(),
  storageNotice: z.string().optional(),
  evidenceExpired: z.boolean().optional(),
  writeMode: policies.shape.writeMode.optional(),
  workflow: workflowSchema.optional().catch(undefined),
  frozen: z
    .object({ site: z.boolean(), config: z.boolean(), digest: z.string(), seed: z.string().optional() })
    .optional(),
  quality: qualitySchema.optional().catch(undefined),
  checkpoint: z.boolean().optional(),
  notes: z.string().optional(),
  learnedCount: z.int().nonnegative().optional(),
  usedPatterns: z.array(z.string().max(250)).max(8).optional(),
  lesson: noteSchema.optional(),
  originalSite: z.string().optional(),
  references: referencesSchema.optional(),
  resumed: z.boolean().optional(),
  visualPreview: z.boolean().optional(),
  forkRound: z.int().min(1).max(20).optional(),
  archiveDigest: z.string().optional(),
  threadId: z.string().optional(),
  answer: z.string().optional(),
  outcome: z.string().optional(),
  id: z.string().uuid(),
  task: TaskSchema,
  output: z.string(),
  outputBase: z.string().optional(),
  started: z.number(),
  ended: z.number().optional(),
  logs: z.array(z.string()),
  changes: changeStatsSchema.optional().catch(undefined),
  messages: z.array(messageSchema).optional().catch(undefined),
  parent: z.string().optional(),
  status: z.enum(['running', 'stopping', 'stopped', 'passed', 'partial', 'failed']),
})
export const savedState = z.object({
  jobs: z.array(savedJob),
  experience: ledgerSchema.optional().catch(undefined),
  learningSalt: z.string().uuid().optional().catch(undefined),
  lessons: z.array(lessonSchema).max(256).optional(),
  books: z.record(z.string(), bookSchema).optional().catch(undefined),
  sites: z.array(z.string()),
  // Tolerate extra fields left by a newer desktop without silently disabling
  // privacy protections on a damaged record. Imports remain strict.
  prefs: preferencesSchema
    .strip()
    .catch(() => ({ ...defaults, localOnly: true, confirmPi: true }))
    .optional(),
  outputBase: z.string().optional(),
  // 0.2 stored these on the root. Migrate without touching history.
  theme: z.enum(['light', 'dark', 'system']).optional(),
  selectedModel: z.string().optional(),
})

type LaunchOptions = {
  producer?: Episode
  id?: string
  addition?: { digest: string } & (
    | { scenario: Scenario }
    | { revision: RevisionRecord }
    | { artwork: ArtworkInput }
  )
  images?: string[]
  parent?: string
  queue?: ReturnType<typeof followup>
  forkRound?: number
  replace?: Job
  resume?: Command
}

// An interrupted run has no sealed delivery. Its checkpoint can still be the
// original input. Prove that at *every* hop, including the newly hashed tree;
// neither a zero edit count nor a matching directory is enough on its own.
export function unchangedResume(jobs: Job[], job: Job, before: Version['before']) {
  if (!job.resumed || !job.threadId || !job.parent || !job.originalSite || !job.frozen) return false
  const input = digest(before)
  if (job.frozen.digest !== input) return false
  let site = job.task.site
  for (const prior of chain(new Map(jobs.map((j) => [j.id, j])), job.parent).reverse()) {
    if (
      prior.threadId !== job.threadId ||
      prior.originalSite !== job.originalSite ||
      site !== join(prior.output, 'play') ||
      !['failed', 'stopped'].includes(prior.status) ||
      !prior.checkpoint ||
      prior.forkRound ||
      prior.delivery ||
      prior.changes?.files.length !== 0 ||
      prior.frozen?.digest !== input
    )
      return false
    site = prior.task.site
    if (site === job.originalSite) return prior.frozen.site
  }
  return false
}

export class Store {
  readonly data: Snapshot = { sites: [], jobs: [], prefs: { ...defaults } }
  private readonly file: string
  readonly references: ReferenceFiles
  private ctrl?: AbortController
  private writing = false
  private studying = false
  readonly previews = new Set<string>()
  readonly directGrants = new Set<string>()
  private planner?: Controller
  private pending?: Promise<void>
  readonly producer = new Producer(
    this,
    (parent, task, producer, first) =>
      this.launch(task, { parent: parent.id, producer, id: first ? producer.run : undefined }),
    (job) => this.notify(job),
  )

  constructor(
    dir: string,
    private root: string,
    private publish: (job: Job) => void,
    private confirmImage: ConfirmImage = async () => false,
    private execute = run,
    private progress?: (id: string, event?: import('../core/contracts.js').RunProgress) => void,
  ) {
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, 'studio.json')
    this.references = new ReferenceFiles(dir)
    if (existsSync(this.file)) {
      try {
        const { prefs, theme, selectedModel, ...rest } = savedState.parse(
          JSON.parse(readFileSync(this.file, 'utf8')),
        )
        this.data = { ...rest, prefs: prefs ?? validatePrefs({ theme, selectedModel }) }
        if (storage) delete this.data.outputBase
        restoreThreads(this.data.jobs)
        this.data.books = restoreBooks(this.data.jobs, this.data.books)
      } catch {
        renameSync(this.file, this.file + '.unreadable-' + Date.now())
        this.data.prefs.localOnly = true
        this.data.prefs.confirmPi = true
        return
      }
      for (const job of this.data.jobs)
        if (['running', 'stopping'].includes(job.status)) {
          job.status = 'stopped'
          if (job.producer)
            job.producer = interruptEpisode(
              job.producer,
              '上次运行中断。未自动重发；请核对剩余额度后再重做本阶段。',
            )
          finishInbox(job)
          job.ended = Date.now()
          job.outcome = job.workflow?.question
            ? '上次任务正在等待你的回答。回答后将继续当前计划。'
            : job.checkpoint
              ? '上次任务中断，已恢复最后的有效保存点。'
              : '上次任务中断，没有新的有效保存点，将沿用本次输入。'
          job.logs.push(job.outcome)
        }
    }
  }
  private notify(job: Job) {
    // Window teardown and native notifications must never prevent a queued
    // experiment from starting or turn a durable post into a failed send.
    try {
      this.publish(job)
    } catch {
      // The next snapshot is authoritative.
    }
  }
  save() {
    const tmp = this.file + '.tmp'
    writeFileSync(tmp, JSON.stringify(this.data), 'utf8')
    renameSync(tmp, this.file)
  }
  private commit(patch: Partial<Snapshot>) {
    const before = { ...this.data }
    Object.assign(this.data, patch)
    try {
      this.save()
    } catch (error) {
      Object.assign(this.data, { outputBase: undefined }, before)
      throw error
    }
  }
  preferences(settings: Preferences, outputBase?: string) {
    const prefs = validatePrefs(settings)
    if (
      prefs.localOnly &&
      this.active &&
      this.data.jobs[0]?.task.mode === 'pi' &&
      !this.data.jobs[0].forkRound
    )
      throw Error('请先停止正在执行的 Pi 任务，再启用仅本地模式。')
    if (outputBase && (!isAbsolute(outputBase) || resolve(outputBase) === dirname(resolve(outputBase))))
      throw Error('请选择独立的输出文件夹。')
    if (storage && outputBase) throw Error('已统一管理存储目录')
    if (prefs.writeMode !== 'direct') this.directGrants.clear()
    this.commit({ prefs, outputBase })
  }
  clear(kind: 'sites' | 'jobs') {
    if (kind === 'jobs') {
      if (this.active) throw Error('任务运行时无法清空历史。')
      const ids = this.data.jobs.flatMap((j) => j.references ?? [])
      this.commit({ jobs: [], books: {} })
      this.references.release(ids, [])
    } else if (kind === 'sites') this.commit({ sites: [] })
    else throw Error('无效的清理范围')
  }
  patterns(reset = false) {
    if (reset) {
      if (this.active) throw Error('请等当前任务结束再清空实测经验。')
      this.commit({ experience: [], learningSalt: undefined })
    }
    return suggestions(this.data.experience ?? [])
  }
  lessons(id?: string, input?: LessonInput | string) {
    const source = id ? this.job(id) : undefined
    const project = source?.originalSite ?? source?.task.site
    const all = this.data.lessons ?? []
    if (typeof input === 'string') {
      const entry = all.find((item) => item.id === input)
      if (!entry || (entry.scope === 'project' && entry.project !== project))
        throw Error('无权移除其他项目的规则')
      this.commit({ lessons: all.filter((item) => item.id !== input) })
    } else if (input) {
      const item = lessonSchema.parse({
        ...input,
        id: randomUUID(),
        project: input.scope === 'project' ? project : undefined,
      })
      if (privateText.test(item.title + ' ' + item.detail)) throw Error('请移除经验中疑似凭据的内容。')
      if (
        all.some(
          (e) =>
            e.scope === item.scope &&
            e.project === item.project &&
            e.skill === item.skill &&
            e.title === item.title &&
            e.detail === item.detail,
        )
      )
        throw Error('此经验已经保存。')
      if (item.scope === 'project' && !project) throw Error('请从项目会话保存规则')
      if (item.scope === 'skill' && !item.skill) throw Error('请选择关联技能')
      if (all.length >= 256) throw Error('请先清理旧经验')
      this.commit({ lessons: [...all, item] })
    }
    return (this.data.lessons ?? []).filter((item) => item.scope !== 'project' || item.project === project)
  }
  bundled(site: string) {
    return !!site && inside(join(this.root, 'resources', 'example'), site)
  }
  remember(path: string) {
    this.commit({ sites: [path, ...this.data.sites.filter((s) => s !== path)].slice(0, 24) })
  }
  get active() {
    return !!this.ctrl || this.writing || this.studying
  }
  job(id: string) {
    const job = this.data.jobs.find((item) => item.id === id)
    if (
      !job ||
      !isAbsolute(job.output) ||
      !experimentName.test(basename(job.output)) ||
      dirname(job.output) !==
        (job.outputBase ? join(job.outputBase, '.gameevolve') : experiments(job.task.site))
    )
      throw Error('没有找到可信的任务记录')
    return job
  }
  // Acknowledging before the durable write would let the UI discard a
  // question or message the engine has not actually accepted.
  private update<K extends 'messages' | 'workflow'>(job: Job, key: K, next: Job[K], transient = false) {
    const previous = job[key]
    job[key] = next
    try {
      if (!transient) this.save()
    } catch (error) {
      job[key] = previous
      throw error
    }
    this.notify(job)
  }
  private editInbox(id: string, edit: (job: Job) => QueueMessage[]) {
    const job = this.job(id)
    if (
      !this.active ||
      job !== this.data.jobs[0] ||
      job.status !== 'running' ||
      job.forkRound ||
      job.producer ||
      job.task.mode !== 'pi' ||
      job.task.chat ||
      this.data.prefs.localOnly
    )
      throw Error('此任务已不接受新消息。')
    this.update(job, 'messages', edit(job))
    return true
  }
  post(
    id: string,
    text: string,
    kind: QueueMessage['kind'],
    options?: QueueMessage['skillOptions'],
    controls?: QueueMessage['controls'],
    rounds?: number,
    strategy?: Strategy,
  ) {
    return this.editInbox(id, (job) => enqueue(job, text, kind, options, controls, rounds, strategy))
  }
  revise(
    id: string,
    messageId: string,
    action: Revision,
    text?: string,
    options?: QueueMessage['skillOptions'],
    controls?: QueueMessage['controls'],
  ) {
    return this.editInbox(id, (job) => revise(job.messages ?? [], messageId, action, text, options, controls))
  }
  forgetThread(thread: string) {
    if (this.active) throw Error('请先结束当前任务。')
    const books = { ...this.data.books }
    if (!Object.hasOwn(books, thread)) throw Error('会话已不存在。')
    const jobs = this.data.jobs.filter((j) => j.threadId !== thread)
    delete books[thread]
    const ids = this.data.jobs.filter((j) => j.threadId === thread).flatMap((j) => j.references ?? [])
    this.commit({ jobs, books })
    this.references.release(ids, jobs)
  }

  manage(thread: string, action: Action) {
    const book = this.data.books?.[thread]
    if (!book || !Object.hasOwn(this.data.books!, thread)) throw Error('会话不存在。')
    if (
      this.active &&
      this.data.jobs[0]?.threadId === thread &&
      !['pin', 'title', 'mark', 'rename'].includes(action.kind)
    )
      throw Error('请先结束当前任务，再切换或调整分支。')
    if (action.kind === 'card' && privateText.test(JSON.stringify(action)))
      throw Error('记录中含有疑似凭据。')
    const next = manage(
      book,
      this.data.jobs.filter((j) => j.threadId === thread),
      action,
    )
    this.commit({ books: { ...this.data.books, [thread]: next } })
    return next
  }
  private overrideModel(task: Task, options: ResumeOptions) {
    const { selectedModel, thinking, subscriptionOnly, timeout, budgetMinutes, visualReview, skipImage } =
      resumeOptionsSchema.parse(options)
    if (!task.chat && visualReview) task.visualReview = visualReview
    if (skipImage && !task.chat && task.mode === 'pi') {
      task.imageMode = 'off'
      delete task.imageProvider
      delete task.imageModel
    }
    Object.assign(task, selectedFields(selectedModel), {
      thinking,
      subscriptionOnly: !selectedModel || !!subscriptionOnly,
      timeout,
      budgetMinutes: budgetMinutes ?? undefined,
    })
  }
  retryTask(id: string, edit?: { goal?: string; feedback?: string }, options?: ResumeOptions) {
    const job = this.job(id)
    if (job.producer) throw Error('请在项目工作台的制作人中重做本阶段。')
    if (job.forkRound) throw Error('请从原候选重新创建人工分支。')
    if (job.parent && !this.data.jobs.some((j) => j.id === job.parent))
      throw Error('早期记录缺少父版本，不能精确重跑。')
    const task = { ...job.task }
    if (options !== undefined) {
      if (!task.chat) throw Error('请从中断处调整模型后继续。')
      this.overrideModel(task, options)
    }
    if (edit !== undefined) {
      // An edited request is a new decision, not a repeat of the old play grant.
      if (task.playMode !== 'off') delete task.playMode
      const patch = z
        .strictObject({
          goal: z.string().trim().max(requestLimit).optional(),
          feedback: z.string().trim().max(requestLimit).optional(),
        })
        .parse(edit)
      if (task.goal) task.goal = patch.goal || undefined
      if (task.feedback || !job.task.goal) task.feedback = patch.feedback || undefined
      if (!task.goal && !task.feedback) throw Error('请填写修改后的消息。')
    }
    if (job.frozen?.site) task.site = join(job.output, 'input')
    if (job.frozen?.config) task.config = join(job.output, 'seed', 'project.json')
    if (this.data.prefs.imageMode === 'off' && task.mode === 'pi') {
      task.imageMode = 'off'
      delete task.imageModel
      delete task.imageProvider
    }
    return TaskSchema.parse(task)
  }
  control(id: string, input: Command) {
    const job = this.job(id)
    if (!this.planner || job !== this.data.jobs[0] || job.status !== 'running')
      throw Error('任务状态已变化，请查看最新进度。')
    this.planner.command(input)
    return job
  }
  private resumable(id: string, input: Command) {
    const command = commandSchema.parse(input)
    const job = this.job(id)
    const book = this.data.books?.[job.threadId ?? job.id]
    if (
      this.active ||
      !job.workflow ||
      job.producer ||
      job.task.mode !== 'pi' ||
      job.task.chat ||
      job.forkRound ||
      !['stopped', 'failed'].includes(job.status) ||
      !book ||
      !chain(new Map(this.data.jobs.map((j) => [j.id, j])), current(book).tip).some((j) => j.id === id)
    )
      throw Error('请在原分支中选择已中断的 Agent 任务。')
    if (command.kind === 'answer' && job.workflow.question?.id !== command.id)
      throw Error('这道问题已处理或已变更，请查看最新计划。')
    if (command.kind !== 'answer' && command.kind !== 'resume') throw Error('请先恢复中断的任务。')
    return job
  }
  resumeTask(id: string, input: Command, options?: ResumeOptions) {
    const source = this.resumable(id, input)
    const task = this.retryTask(id)
    task.strategy = source.workflow!.strategy
    // A user who raised the idle limit after a timeout shouldn't have to
    // reconstruct the whole task to make that change take effect.
    task.timeout = Math.max(task.timeout ?? 0, this.data.prefs.timeout)
    if (options !== undefined) this.overrideModel(task, options)
    if (!playable(source)) return TaskSchema.parse(task)
    // The checkpoint configuration already includes prior design decisions.
    // Reuse only the request and controls, not a fresh design or file grant.
    const { entry, width, height, state, edit, entryGrant, design, preferences, ...retained } = task
    return TaskSchema.parse({ ...retained, ...snapshotOf(source) })
  }
  start(input: Task, parent?: string, replacement?: string, resume?: Command, images?: string[]) {
    if (this.active) throw Error('已有任务运行中')
    const prefs = this.data.prefs
    const task = TaskSchema.parse(withDefaults(input, prefs))
    if (task.config && task.access === 'auto' && !replacement) {
      const source = parent ? snapshotOf(this.job(parent)) : undefined
      if (!source || source.access !== 'auto' || source.config !== task.config || source.site !== task.site)
        delete task.access
    }
    if (resume) {
      if (!parent || replacement) throw Error('无效的任务恢复起点。')
      this.resumable(parent, resume)
    }
    if (replacement || resume) {
      // Replay the original controls, but never re-enable a revoked authorization.
      task.extraSkills = input.extraSkills?.filter((s) => prefs.extraSkills.includes(s))
      if (input.uiSkill === false) task.uiSkill = false
      if (input.feedbackSkill === false) task.feedbackSkill = false
      if (input.vfxSkill === false) task.vfxSkill = false
      for (const key of [
        'maxP95Ms',
        'patience',
        'muted',
        'reducedMotion',
        'smallScreen',
        'artGuide',
      ] as const)
        if (input[key] !== undefined) Object.assign(task, { [key]: input[key] })
    }
    if (replacement) {
      const old = this.job(replacement)
      if (old.producer) throw Error('制作阶段不能作为普通消息重跑。')
      const book = this.data.books?.[old.threadId ?? old.id]
      if (
        !book ||
        parent !== old.parent ||
        !chain(new Map(this.data.jobs.map((j) => [j.id, j])), current(book).tip).some((j) => j.id === old.id)
      )
        throw Error('重跑起点已变化，请重新选择消息。')
      return this.launch(task, { parent, replace: old })
    }
    if (images?.length && (task.mode !== 'pi' || resume)) throw Error('此任务不能添加参考图。')
    return this.launch(task, { parent, resume, images })
  }
  async study<T>(run: () => Promise<T>) {
    if (this.active) throw Error('请先等正在执行的任务结束。')
    this.studying = true
    try {
      const task = run()
      this.pending = task.then(
        () => undefined,
        () => undefined,
      )
      return await task
    } finally {
      this.studying = false
    }
  }
  recordStudy<K extends keyof typeof studies>(job: Job, key: K, value: NonNullable<Job[K]>) {
    if (this.job(job.id) !== job) throw Error('保存点已经变化。')
    const prior = job[key]
    Object.assign(job, { [key]: studies[key].parse(value) })
    try {
      this.save()
    } catch (e) {
      job[key] = prior
      throw e
    }
    this.notify(job)
  }
  extend(source: Job, addition: NonNullable<LaunchOptions['addition']>) {
    if (this.active || source !== this.job(source.id) || !playable(source))
      throw Error('版本已变化，请重新验证。')
    const task = TaskSchema.parse(
      withDefaults(
        {
          ...snapshotOf(source),
          mode: 'local',
          rounds: 0,
          browser: source.task.browser,
          feedback:
            'scenario' in addition
              ? '加入回归 · ' + addition.scenario.id
              : 'revision' in addition
                ? revisionLabel(addition.revision)
                : '局部换图 · ' + addition.artwork.stamp.path,
        },
        this.data.prefs,
      ),
    )
    return this.launch(task, { parent: source.id, addition })
  }
  fork(id: string, round: number) {
    if (this.active) throw Error('请等当前任务结束再开分支。')
    const source = this.job(id)
    if (
      !Number.isSafeInteger(round) ||
      round < 1 ||
      round > 20 ||
      !playable(source) ||
      source.forkRound ||
      !['passed', 'partial'].includes(source.status)
    )
      throw Error('请选择已完成任务中可回放的候选。')
    // Preserve the parent's model choices for the *next* turn. This run is always offline.
    const task = { ...source.task, feedback: '从第 ' + round + ' 轮撤回的候选开分支' }
    return this.launch(task, { parent: id, forkRound: round })
  }
  private launch(
    task: Task,
    {
      parent,
      queue,
      forkRound,
      replace,
      resume,
      images,
      addition,
      producer,
      id = randomUUID(),
    }: LaunchOptions,
  ) {
    if (
      !((task.chat || task.create) && !task.site) &&
      (!isAbsolute(task.site) || resolve(task.site) === dirname(resolve(task.site)))
    )
      throw Error('请选择 Web 游戏目录或 Unity 工程根目录')
    const source = producer ? this.job(producer.input.id) : parent ? this.job(parent) : undefined
    const outputBase = storage?.runs ?? (queue ? source?.outputBase : this.data.outputBase)
    const policy = policies.parse(this.data.prefs)
    const demo = this.bundled(task.site)
    const artworkInput = addition && 'artwork' in addition ? addition.artwork : undefined
    if (producer && task.mode === 'pi') policy.maxCalls = Math.min(policy.maxCalls, stageLimit(producer))
    const exportOnly = !!producer || !!artworkInput || source?.exportOnly || replace?.exportOnly
    if (
      exportOnly ||
      addition ||
      task.create ||
      demo ||
      (source?.originalSite && storage && inside(storage.root, source.originalSite))
    )
      policy.writeMode = 'isolate'
    const path = outputFor(task.site)
    const job: Job = {
      id,
      producer,
      threadId: replace?.threadId ?? source?.threadId ?? source?.id ?? id,
      originalSite:
        replace?.originalSite || replace?.task.site || source?.originalSite || source?.task.site || task.site,
      status: 'running',
      writeMode: policy.writeMode,
      replacement: artworkInput?.stamp,
      exportOnly,
      revision: addition && 'revision' in addition ? addition.revision : undefined,
      resumed: !!resume || undefined,
      forkRound,
      task,
      started: Date.now(),
      outputBase,
      output: outputBase ? join(outputBase, '.gameevolve', basename(path)) : path,
      logs: [],
      messages: queue?.waiting,
      parent,
    }
    if (demo) job.originalSite = join(job.output, '雾岬信号')
    if (task.create && !job.originalSite) job.originalSite = join(job.output, '新游戏')
    // Commit the transfer atomically. If the write fails the original messages
    // remain recoverable drafts; a restart never auto-submits anything.
    let jobs = this.data.jobs
    if (source && queue) {
      const previous = {
        ...source,
        messages: source.messages
          ?.filter((m) => !queue.waiting.includes(m))
          .map((m) => (m === queue.first ? { ...m, state: 'sent' as const, child: job.id } : { ...m })),
      }
      finishInbox(previous)
      jobs = [previous, ...jobs.slice(1)]
    }
    const thread = job.threadId!
    const book = advance(this.data.books?.[thread], job, !!replace, jobs)
    if (demo && !book.title) book.title = '雾岬信号 · 试玩内置示例'
    const learning = this.data.prefs.learnFromRuns && !task.chat && !forkRound && task.mode !== 'init'
    const events: Experience[] = []
    const controller = new AbortController()
    const context = source && task.mode === 'pi' && !forkRound ? branchContext(jobs, source) : undefined
    const planner =
      task.mode === 'pi' && !task.chat && !forkRound
        ? new Controller(
            controller.signal,
            (next, transient) => {
              if (this.ctrl !== controller || controller.signal.aborted || job.status !== 'running') return
              this.update(job, 'workflow', next, transient)
            },
            resume ? source!.workflow : undefined,
            context?.knowledge,
            resume,
            context?.trails,
          )
        : undefined
    // A resumed answer is part of the launch transaction. Imports, site
    // validation or a second interruption can all happen before planner.begin.
    if (resume && planner) job.workflow = structuredClone(planner.current)
    const budget = producer ? new ProducerBudget(producer) : undefined
    let proof: Proof | undefined
    let rejected: string | undefined
    const created: string[] = []
    let references: string[] | undefined
    try {
      job.references = images?.length
        ? this.references.save(images, created)
        : (replace?.references ?? (resume ? source?.references : undefined))
      if (job.references?.length) references = this.references.paths(job.references)
      this.commit({ jobs: [job, ...jobs], books: { ...this.data.books, [thread]: book } })
    } catch (error) {
      this.references.release(created, this.data.jobs)
      throw error
    }
    this.ctrl = controller
    this.planner = planner
    budget?.watch(
      () => {
        this.save()
        this.notify(job)
      },
      (error) => controller.abort(error),
    )
    if (queue) this.notify(jobs[0])
    this.notify(job)
    // Only callbacks attached to the current run may mutate a job. Allow
    // final checkpoint writes during cancellation, not after stop resolves.
    const attached = () => this.ctrl === controller
    const track =
      <T>(update: (value: T) => void) =>
      (value: T) => {
        if (attached()) update(value)
      }
    const emit = (msg: string) => {
      if (!attached()) return
      job.logs.push(msg.slice(0, 4000))
      job.logs = job.logs.slice(-250)
      this.notify(job)
    }
    const waiting = () =>
      attached() ? (job.messages?.filter((m) => m.kind === 'steer' && m.state === 'pending') ?? []) : []
    const agreement =
      producer && source?.producer?.run === producer.run ? source.producer.proof?.contract : undefined
    // A final goal must not prevent an earlier stage from improving towards it.
    const fallback =
      producer && !producer.plan.steps.slice(producer.index).some((s) => s.kind === 'improve')
        ? producer.plan.target
        : undefined
    const execute = forkRound ? managed(branchRun(source!, forkRound)) : this.execute
    const input = replace ?? (resume && !source?.checkpoint ? source : undefined)
    this.pending = execute(task, job.output, this.root, controller.signal, emit, {
      sealed: async (version, status) => {
        if (!producer) return this.publishVersion(job, version, status, controller.signal)
        if (status !== 'passed' || !storage) return
        try {
          const origin = this.producer.origin(producer)
          proof = await proveStage(
            storage,
            job,
            version,
            { output: this.job(origin.id).output, digest: origin.digest },
            agreement,
            controller.signal,
            emit,
          )
        } catch (error) {
          rejected = (error as Error).message || '制作验收未通过。'
          emit(rejected)
        }
      },
      references,
      usage: track((value) => {
        job.usage = value
        try {
          budget?.charge(value, () => this.save())
        } catch (error) {
          controller.abort(error)
          throw error
        }
        this.notify(job)
      }),
      progress: (event) => {
        if (attached() && !controller.signal.aborted) this.progress?.(job.id, event)
      },
      origin: job.originalSite,
      policy,
      controller: planner,
      inheritAccess: !!task.config && task.access === 'auto' && !!(source || replace),
      repairDraft:
        source?.status === 'partial' &&
        source.archiveDigest &&
        !replace &&
        !forkRound &&
        !resume &&
        task.site === join(source.output, 'play') &&
        task.config === join(source.output, 'project.json')
          ? (digest) => repairDraft(source, digest, storage).catch(() => undefined)
          : undefined,
      pendingReview:
        resume?.kind === 'resume' && source?.archiveDigest && source.status === 'failed'
          ? () => pendingReview(source).catch(() => undefined)
          : undefined,
      resolveFocus: async () => {
        const mark = annotation([task.goal, task.feedback].join('\n'))
        if (!mark) return
        const versions = source
          ? chain(new Map(jobs.map((j) => [j.id, j])), source.id).filter((j) => j.id.startsWith(mark.key))
          : []
        if (versions.length !== 1) throw Error('只能引用当前会话分支中的实机截图。')
        return {
          image: await framePath(versions[0].output, mark.round, mark.scene, mark.step),
          description: mark.description,
        }
      },
      experience: learning ? anonymous(this.data.experience ?? []) : undefined,
      observed: learning
        ? track((batch: Experience[]) => {
            events.push(...batch)
          })
        : undefined,
      recalled: learning
        ? track((hints: string[]) => {
            const unique = [...new Set([...(job.usedPatterns ?? []), ...hints])]
            if (
              unique.length !== (job.usedPatterns?.length ?? 0) &&
              (!job.usedPatterns || job.usedPatterns.length < 8)
            ) {
              job.usedPatterns = unique.slice(0, 8)
              emit('已匹配 ' + job.usedPatterns.length + ' 条历史实测经验，仅供规划参考')
            }
          })
        : undefined,
      lessons: lessonsFor(this.data.lessons ?? [], job.originalSite!),
      suggest: track((lesson) => {
        job.lesson = lesson
      }),
      artworkInput,
      freezeSite:
        !!artworkInput ||
        !jobs.some(
          (j) =>
            join(j.output, 'play') === task.site || (j.frozen?.site && join(j.output, 'input') === task.site),
        ),
      regression: addition && 'scenario' in addition ? addition.scenario : undefined,
      revision: job.revision,
      agreement,
      fallbackCheck: fallback ? (first, second) => verifyReading(fallback, first, second) : undefined,
      baselinePair:
        producer?.plan.steps[producer.index]?.kind === 'check'
          ? (project, first, second) => {
              job.inspection = diagnose(project, producer.input.digest, first, second, agreement)
            }
          : undefined,
      expectedWebRecipe: producer?.input.recipe,
      expectedInput: producer?.input.digest ?? addition?.digest ?? input?.frozen?.digest,
      expectedSeed: input?.frozen?.seed,
      frozen: track((snapshot) => {
        job.frozen = snapshot
        this.save()
      }),
      quality: track((point) => {
        job.quality = point
      }),
      checkpoint: track((ok) => {
        job.checkpoint = ok
        this.save()
      }),
      firstPlayable: () => {
        if (attached()) job.firstPlayableAt = Date.now()
      },
      previewReady: () => {
        if (attached()) job.visualPreview = true
      },
      notes: track((value) => {
        job.notes = value
      }),
      approveImage: this.data.prefs.confirmImage ? this.confirmImage : 'auto',
      conversation: context?.conversation,
      answer: track((value) => {
        job.answer = value
      }),
      outcome: track((value) => {
        job.outcome = value
      }),
      changes: track((stats) => {
        job.changes = stats
        this.notify(job)
      }),
      hasSteering: () => waiting().length > 0,
      steer: (stage) => {
        const pending = waiting()
        if (pending.length) {
          this.editInbox(job.id, (j) =>
            j.messages!.map((m) => (pending.includes(m) ? { ...m, state: 'applied', stage } : m)),
          )
          emit('已接收 ' + pending.length + ' 条引导 · ' + stage)
        }
        return pending.map((m) => m.text)
      },
    })
      .then(async (status) => {
        if (
          !forkRound &&
          !task.chat &&
          !job.workflow?.readonly &&
          task.mode !== 'init' &&
          status !== 'failed'
        ) {
          job.archiveDigest = existsSync(join(job.output, 'run.json'))
            ? await archiveDigest(job.output).catch(() => 'unavailable')
            : 'unavailable'
        }
        if (storage && !task.chat && !job.workflow?.readonly && status !== 'failed') {
          try {
            await maintainProject(storage, this, job, controller.signal)
          } catch (e) {
            job.storageNotice = '版本处理未完成：' + (e as Error).message
            emit(job.storageNotice)
          }
        }
        job.status = status
      })
      .catch(async (error) => {
        if (!controller.signal.aborted) {
          if (job.checkpoint && job.logs.some((line) => line.startsWith('实机对稿中断，'))) {
            job.archiveDigest = await archiveDigest(job.output).catch(() => undefined)
          }
          emit(error.message ?? String(error))
          const reason = job.logs.at(-1)?.split(/\r?\n/)[0]?.slice(0, 240)
          job.outcome =
            (reason || '这次没能完成。').replace(/[。.]?$/, '。') +
            (task.chat
              ? '可以重试这条消息。'
              : job.archiveDigest
                ? '工作稿已单独保存，尚未采纳。点「从中断处继续」可重新跑实机对稿。'
                : job.checkpoint
                  ? job.changes?.files.length
                    ? '已保留通过复测的改动。'
                    : '保存点仍是本次开始时的版本，没有留下新改动。'
                  : '这次没有生成可用的新版本。')
        }
        job.status = 'failed'
      })
      .finally(() => {
        if (controller.signal.aborted) {
          job.status = 'stopped'
          job.outcome = task.chat
            ? '已停止回复。'
            : (job.checkpoint
                ? '已停止。保留最后通过复测的版本，净修改 ' + (job.changes?.files.length ?? 0) + ' 个文件。'
                : '已停止，本次没有新的有效保存点。') + '未执行的消息不会自动发送。'
          job.notes = undefined
        }
        // Commit once per finished task, never once per checkpoint or summary.
        if (
          learning &&
          this.data.prefs.learnFromRuns &&
          job.checkpoint &&
          ['passed', 'partial'].includes(job.status) &&
          events.length
        ) {
          Object.assign(
            this.data,
            recordTrial(this.data.experience ?? [], events, job.originalSite!, this.data.learningSalt),
          )
          job.learnedCount = events.length
        }
        job.ended = Date.now()
        this.ctrl = undefined
        this.planner = undefined
        if (producer && budget) {
          budget.settle()
          const failed =
            job.status !== 'passed'
              ? job.outcome || '阶段未通过完整回归。'
              : !job.archiveDigest || job.archiveDigest === 'unavailable'
                ? '未能封存阶段报告。'
                : undefined
          job.producer = finishEpisode(producer, proof, budget.failure ?? failed ?? rejected)
          if (job.producer.phase === 'accepted') {
            try {
              this.producer.advance(job)
              this.notify(job)
              return
            } catch (error) {
              job.producer = {
                ...job.producer,
                phase: 'hold',
                reason: ('下一阶段尚未启动：' + (error as Error).message).slice(0, 900),
              }
            }
          }
        }
        const queue = producer ? undefined : followup(job)
        if (queue && !this.data.prefs.localOnly) {
          try {
            const p = this.data.prefs
            const t = queue.task
            t.extraSkills = t.extraSkills?.filter((name) => p.extraSkills.includes(name))
            t.uiSkill = t.uiSkill !== false && p.uiSkill
            t.feedbackSkill = t.feedbackSkill !== false && p.feedbackSkill
            t.vfxSkill = t.vfxSkill !== false && p.vfxSkill
            if (p.imageMode === 'off') {
              t.imageMode = 'off'
              delete t.imageProvider
              delete t.imageModel
            }
            this.launch(TaskSchema.parse(t), { parent: job.id, queue })
            return
          } catch {
            job.logs.push('无法创建后续任务，队列已保留为未发送消息。')
          }
        }
        finishInbox(job)
        try {
          this.save()
        } catch {
          job.logs.push('本机历史保存失败，请检查磁盘空间。')
        }
        this.notify(job)
      })
    return job
  }
  private async publishVersion(
    job: Job,
    { before, after }: Version,
    status: Job['status'],
    signal: AbortSignal,
  ) {
    const original = job.originalSite!
    if (
      job.exportOnly ||
      job.task.create ||
      job.forkRound ||
      this.bundled(original) ||
      inside(storage!.root, original)
    )
      return
    const source = this.data.jobs.find(
      (old) => old.originalSite === original && join(old.output, 'play') === job.task.site,
    )
    const anchor = this.data.jobs.find(
      (old) =>
        old.originalSite === original &&
        old.task.site === original &&
        join(old.output, 'input') === job.task.site,
    )
    // A previously isolated ancestor may predate complete artwork receipts.
    // A reconstructed lineage is for a user-initiated adoption only.
    if (
      source &&
      (!source.delivery || source.delivery.blocked) &&
      job.writeMode !== 'direct' &&
      !job.forkRound
    ) {
      try {
        job.delivery = await adoptionPlan(storage!, this.data.jobs, job, { before, after })
        if (source.visualPreview) job.visualPreview = true
        this.save()
        return
      } catch {
        /* Fall through to the normal unchanged-checkpoint guard. */
      }
    }
    if (
      original !== job.task.site &&
      !source?.delivery &&
      !(anchor?.frozen?.digest === job.frozen?.digest && anchor?.frozen) &&
      !unchangedResume(this.data.jobs, job, before)
    ) {
      if (job.writeMode !== 'isolate')
        job.storageNotice = '无法确认副本和原工程的对应关系，改动留在副本里。要写回，请从原工程新建对话。'
      return
    }
    job.delivery = deliveryPlan(before, after, source?.delivery)
    if (
      source?.visualPreview &&
      source.delivery?.state !== 'applied' &&
      source.delivery?.files.length &&
      job.delivery.files.length
    )
      job.visualPreview = true
    if (job.delivery.blocked) job.storageNotice = job.delivery.blocked
    this.save()
    if (
      status === 'passed' &&
      !job.visualPreview &&
      job.checkpoint &&
      job.changes?.files.length &&
      job.delivery.files.length &&
      !job.delivery.blocked &&
      job.writeMode === 'direct' &&
      this.directGrants.has(original) &&
      !signal.aborted
    ) {
      try {
        await transfer(storage!, original, job.output, job.delivery, false, () => this.save(), signal)
      } catch (error) {
        job.storageNotice = '自动写回未完成：' + (error as Error).message
      }
    }
  }
  private async write(job: Job, undo: boolean) {
    const release = await acquire(storage!.root)
    try {
      await transfer(storage!, job.originalSite!, job.output, job.delivery!, undo, () => this.save())
      job.storageNotice = undefined
    } finally {
      await release()
    }
  }
  async manualPlan(id: string, undo: boolean) {
    const job = this.job(id)
    if (this.bundled(job.originalSite ?? '')) throw Error('内置示例请先导出副本，不能改动安装目录。')
    if (job.exportOnly) throw Error('该分支只支持导出副本，不能覆盖原工程。')
    if (job.task.create) throw Error('创造模式请导出工程副本，不覆盖原工程。')
    if (
      this.active ||
      !storage ||
      !job.checkpoint ||
      !job.originalSite ||
      inside(storage.root, job.originalSite) ||
      job.forkRound ||
      (!undo && job.status !== 'passed')
    )
      throw Error('请先等待这个版本通过验收。')
    const plan =
      job.delivery && !job.delivery.blocked
        ? job.delivery
        : undo
          ? undefined
          : await adoptionPlan(storage, this.data.jobs, job)
    if (!plan?.files.length || plan.blocked) throw Error(plan?.blocked || '没有可采纳的改动。')
    if (!undo) {
      // Do not promote a stale receipt just because the working tree is still
      // playable. Recovery is deliberately independent of the replay archive.
      const index = await loadIndex(job.output, 'play').catch(() => undefined)
      if (
        !index ||
        (plan.digest !== digest(index) && plan.digest !== checkoutDigest(index)) ||
        plan.files.some((file) => index.get(file.path) !== file.after) ||
        (job.archiveDigest?.length === 64 &&
          job.archiveDigest !== (await archiveDigest(job.output).catch(() => '')))
      )
        throw Error('验收记录或文件清单已改变，未写入原工程。请重新验收。')
    }
    return structuredClone(plan)
  }
  async transfer(id: string, undo: boolean, confirmed?: NonNullable<Job['delivery']>) {
    if (this.active) throw Error('请先结束正在运行的任务。')
    const job = this.job(id)
    if (confirmed) {
      const fresh = await this.manualPlan(id, undo)
      if (this.active || job !== this.job(id) || JSON.stringify(fresh) !== JSON.stringify(confirmed))
        throw Error('版本已变化，请重新确认。')
      job.delivery = fresh
    }
    if (
      !storage ||
      !job.originalSite ||
      !job.delivery ||
      job.exportOnly ||
      !job.checkpoint ||
      (job.writeMode === 'isolate' && !confirmed) ||
      (!undo && job.status !== 'passed')
    )
      throw Error('此版本未通过写回条件。')
    this.writing = true
    this.pending = this.write(job, undo)
    try {
      await this.pending
      this.save()
    } finally {
      this.writing = false
      this.notify(job)
    }
  }
  async exportProject(id: string, parent: string) {
    if (this.active) throw Error('请先等当前任务结束。')
    const job = this.job(id)
    const paths = storage
    const original = job.originalSite
    if (!paths || !original || !playable(job) || !job.checkpoint) throw Error('没有可导出的保存点。')
    this.writing = true
    let destination = ''
    this.pending = (async () => {
      const release = await acquire(paths.root)
      try {
        destination = await exportVersion(
          paths,
          job.output,
          original,
          parent,
          job.task.create ? job.workflow?.production?.design.title : undefined,
          job.producer?.proof?.digest,
        )
      } finally {
        await release()
      }
    })()
    try {
      await this.pending
      return destination
    } finally {
      this.writing = false
      this.notify(job)
    }
  }
  async stop(id?: string) {
    if (this.writing || this.studying) {
      await this.pending?.catch(() => {})
      return
    }
    if (!this.ctrl || (id && this.data.jobs[0].id !== id)) return
    this.data.jobs[0].status = 'stopping'
    this.notify(this.data.jobs[0])
    this.ctrl.abort(new Error('用户已停止任务'))
    await this.pending
  }
}
