import { randomUUID } from 'node:crypto'
import { steeringLimit } from '../messages.js'
import { z } from 'zod'
import { strategySchema, type Strategy } from '../agent/contracts.js'
import { snapshotOf } from './thread.js'
import { creating } from '../routes.js'
import type { Job } from './shared.js'
import type { Task } from '../engine.js'
import { skillOptionsSchema, type SkillOptions } from '../skill-options.js'
import { modelControlsSchema, selectedFields, type ModelControls } from '../model-controls.js'

const body = z.string().trim().min(1).max(steeringLimit)
export const messageSchema = z.object({
  id: z.string().uuid(),
  text: body,
  created: z.number(),
  kind: z.enum(['steer', 'followup']),
  state: z.enum(['pending', 'applied', 'sent', 'unused']),
  stage: z.string().optional(),
  child: z.string().uuid().optional(),
  skillOptions: skillOptionsSchema.optional(),
  controls: modelControlsSchema.optional(),
  rounds: z.int().min(1).max(20).optional(),
  strategy: strategySchema.optional(),
})
export type QueueMessage = z.infer<typeof messageSchema>
export type Revision = 'remove' | 'first' | 'steer' | 'edit'

export function enqueue(
  job: Job,
  text: string,
  kind: QueueMessage['kind'],
  skillOptions?: SkillOptions,
  controls?: ModelControls,
  rounds?: number,
  strategy?: Strategy,
) {
  if (kind === 'followup' && job.task.rounds === 0) throw Error('仅评审任务不创建后续迭代。')
  const queue = job.messages ?? []
  if (queue.length >= 32 || queue.filter((m) => m.state === 'pending').length >= 12)
    throw Error('消息较多，请等队列处理后继续，或从保留版开始新任务。')
  return [
    ...queue,
    messageSchema.parse({
      id: randomUUID(),
      created: Date.now(),
      kind,
      text,
      state: 'pending',
      skillOptions: kind === 'followup' ? (skillOptions ?? job.task.skillOptions) : undefined,
      controls: kind === 'followup' ? controls : undefined,
      rounds: kind === 'followup' ? rounds : undefined,
      strategy: kind === 'followup' ? strategy : undefined,
    }),
  ]
}

export function revise(
  queue: QueueMessage[],
  id: string,
  action: Revision,
  text?: string,
  skillOptions?: SkillOptions,
  controls?: ModelControls,
) {
  const message = queue.find((m) => m.id === id && m.state === 'pending')
  if (!message) throw Error('这条消息已处理，不能再修改。')
  const other = queue.filter((m) => m.id !== id)
  switch (action) {
    case 'remove':
      return other
    case 'first': {
      const i = other.findIndex((m) => m.state === 'pending' && m.kind === message.kind)
      if (i < 0) return queue
      return [...other.slice(0, i), message, ...other.slice(i)]
    }
    case 'steer':
      return queue.map((m) =>
        m !== message
          ? m
          : {
              ...m,
              kind: 'steer' as const,
              skillOptions: undefined,
              controls: undefined,
              rounds: undefined,
              strategy: undefined,
            },
      )
    case 'edit': {
      const value = body.parse(text)
      const options =
        message.kind === 'followup' && skillOptions
          ? skillOptionsSchema.parse(skillOptions)
          : message.skillOptions
      const model =
        message.kind === 'followup' && controls ? modelControlsSchema.parse(controls) : message.controls
      return queue.map((m) =>
        m === message ? { ...m, text: value, skillOptions: options, controls: model } : m,
      )
    }
    default:
      throw Error('无效的队列操作')
  }
}

export function finishInbox(job: Job) {
  for (const m of job.messages ?? []) if (m.state === 'pending') m.state = 'unused'
}

/** The child inherits only the retained snapshot and explicit run controls,
 * never a fresh project path, wider edit list or another model from preferences. */
export function followup(job: Job) {
  if (job.task.chat) return
  if (job.task.mode !== 'pi' || !['passed', 'partial'].includes(job.status)) return
  const [first, ...waiting] = (job.messages ?? []).filter(
    (m) => m.kind === 'followup' && m.state === 'pending',
  )
  if (!first) return
  const t = job.task
  const source = snapshotOf(job)
  const controls = first.controls
  const imageMode = controls?.imageMode ?? t.imageMode
  const task: Task = {
    ...source,
    ...(creating(job) && { create: true }),
    mode: 'pi',
    feedback: source.config ? first.text : undefined,
    goal: source.config ? undefined : first.text,
    strategy: first.strategy,
    playMode: controls?.playMode,
    rounds: first.rounds ?? t.rounds,
    ...(controls ? selectedFields(controls.selectedModel) : { provider: t.provider, model: t.model }),
    subscriptionOnly: controls ? controls.subscriptionOnly : t.subscriptionOnly,
    thinking: controls?.thinking ?? t.thinking,
    visualReview: controls?.visualReview ?? t.visualReview,
    timeout: t.timeout,
    video: t.video,
    browser: t.browser,
    budgetMinutes: t.budgetMinutes,
    imageMode,
    imageProvider: imageMode === 'off' ? undefined : t.imageProvider,
    imageModel: imageMode === 'off' ? undefined : t.imageModel,
    uiSkill: t.uiSkill,
    feedbackSkill: t.feedbackSkill,
    vfxSkill: t.vfxSkill,
    extraSkills: t.extraSkills,
    skillOptions: first.skillOptions ?? t.skillOptions,
  }
  return { task, first, waiting }
}
