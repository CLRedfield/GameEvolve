import { randomUUID } from 'node:crypto'
import { selectedFields } from '../model-controls.js'
import { current, playable, snapshotOf } from '../routes.js'
import { TaskSchema, type Task } from '../engine.js'
import {
  initialEpisode,
  nextEpisode,
  remainingTime,
  stageAt,
  stageLimit,
  targetText,
  type Episode,
  type ProducerAction,
  type ProducerInput,
  type ProducerPlan,
} from '../studio/producer.js'
import { withDefaults, type Preferences } from './preferences.js'
import type { Job } from './shared.js'
import type { Store } from './store.js'

function taskFor(input: Job, e: Episode, p: Preferences): Task {
  if (!playable(input) || !input.checkpoint || !['passed', 'partial'].includes(input.status))
    throw Error('请从已归档的可玩版本启动制作。')
  const step = stageAt(e.plan, e.index)
  const model = step.kind === 'improve'
  if (model && !stageLimit(e)) throw Error('该阶段没有剩余的模型调用额度。')
  const budget = Math.min(remainingTime(e) / 60000, p.budgetMinutes ?? Infinity)
  const task: Task = {
    ...snapshotOf(input),
    browser: input.task.browser ?? p.browser,
    video: p.video,
    timeout: p.timeout,
    budgetMinutes: budget,
    mode: model ? 'pi' : 'local',
    rounds: step.rounds,
  }
  if (!model) return TaskSchema.parse(task)
  const inspection = input.inspection?.digest === e.input.digest ? input.inspection : undefined
  const feedback = [
    '制作总目标：' + e.plan.goal,
    '本阶段只完成：' + step.instruction,
    e.revision && '重做说明：' + e.revision,
    e.plan.target && '最终验收目标：' + targetText(e.plan.target),
    e.plan.bothOutcomes && '交付时须能稳定复现胜利和失败。',
    inspection?.findings.length
      ? '上轮实测提示（仅作线索，不扩大本阶段范围）：' +
        inspection.findings
          .slice(0, 3)
          .map((s) => s.title)
          .join('；')
      : undefined,
    '保留已有回归路线和断言；本阶段必须保留经实测的文件改动。',
  ]
    .filter(Boolean)
    .join('\n')
  const options = withDefaults(
    {
      ...task,
      ...selectedFields(e.plan.model),
      subscriptionOnly: true,
      feedback,
      design: 'keep',
      strategy: 'direct',
      playMode: 'off',
      imageMode: 'off',
      visualReview: 'blind',
    },
    p,
  )
  // Do not implicitly opt in to new external skills, attachments or image providers.
  options.extraSkills = []
  return TaskSchema.parse(options)
}

type Launch = (parent: Job, task: Task, e: Episode, first: boolean) => Job
export class Producer {
  constructor(
    private store: Store,
    private launch: Launch,
    private publish: (job: Job) => void,
  ) {}
  private dispatch(parent: Job, e: Episode, first = false) {
    const input = this.store.job(e.input.id)
    if (this.store.active || parent.threadId !== input.threadId) throw Error('当前项目状态已变化。')
    return this.launch(parent, taskFor(input, e, this.store.data.prefs), e, first)
  }
  private tip(job: Job) {
    const book = this.store.data.books?.[job.threadId ?? job.id]
    if (!book || current(book).tip !== job.id || this.store.job(job.id) !== job)
      throw Error('请切回原分支的最新任务。')
    return current(book).id
  }
  start(job: Job, plan: ProducerPlan, input: ProducerInput, branch: string) {
    if (this.tip(job) !== branch || input.id !== job.id) throw Error('制作起点已变化。')
    return this.dispatch(job, initialEpisode(randomUUID(), plan, input), true)
  }
  origin(e: Episode) {
    const first = this.store.job(e.run).producer
    if (!first || first.run !== e.run || first.index !== 0) throw Error('无法核对制作计划的起点。')
    return first.input
  }
  cursor(job: Job) {
    const e = job.producer
    if (!e || this.tip(job) !== e.run || this.store.data.jobs.find((j) => j.producer?.run === e.run) !== job)
      throw Error('请在制作分支的最新阶段操作，不能从回退记录重复推进。')
    return e
  }
  // A continuation commits the previous decision and the next job together.
  // Keep object identity while running: the active budget owns this record.
  private commit(job: Job, change: Partial<Episode>, next?: Episode) {
    const e = job.producer!
    const prior = { ...e }
    let result = job
    try {
      Object.assign(e, change)
      if (next) result = this.dispatch(job, next)
      else this.store.save()
    } catch (error) {
      for (const key of Object.keys(change)) if (!Object.hasOwn(prior, key)) Reflect.deleteProperty(e, key)
      Object.assign(e, prior)
      throw error
    }
    this.publish(job)
    return result
  }
  action(job: Job, action: ProducerAction) {
    const e = this.cursor(job)
    if (action.kind === 'hold' || action.kind === 'unhold') {
      if (job.status !== 'running' || e.phase !== 'running' || e.index === e.plan.steps.length)
        throw Error('这一阶段已经结束或正在最终验收。')
      return this.commit(job, { pause: action.kind === 'hold' })
    }
    if (this.store.active || !['blocked', 'hold', 'review'].includes(e.phase))
      throw Error('请等待当前任务结束，或重新选择制作阶段。')
    if (action.kind === 'cancel') return this.commit(job, { phase: 'cancelled' })
    if (action.kind === 'retry')
      return this.commit(job, { phase: 'retried', note: action.note }, nextEpisode(e, action.note))
    if (action.kind === 'approve' && e.phase === 'review' && e.proof?.id === job.id) {
      if (e.index === e.plan.steps.length) {
        if (e.proof.repeats !== 2) throw Error('缺少交付复测。')
        return this.commit(job, { phase: 'delivered', note: action.note })
      }
      return this.commit(job, { phase: 'accepted', note: action.note }, nextEpisode(e))
    }
    if (action.kind === 'resume' && e.phase === 'hold')
      return this.commit(job, { phase: 'accepted' }, nextEpisode(e))
    throw Error('阶段不接受该操作。')
  }
  advance(job: Job) {
    const e = this.cursor(job)
    if (e.phase !== 'accepted') throw Error('不能跳过阶段审核。')
    this.dispatch(job, nextEpisode(e))
  }
}
