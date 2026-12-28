import { requestLimit } from '../messages.js'
import { z } from 'zod'
import { strategySchema } from '../agent/contracts.js'
import { chain, creating, snapshotOf } from '../routes.js'
export { snapshotOf } from '../routes.js'
import { skillOptionsSchema } from '../skill-options.js'
import { modelControlsSchema, selectedFields } from '../model-controls.js'
import type { ConversationTurn } from '../core/contracts.js'
import type { Task } from '../engine.js'
import type { Job } from './shared.js'
import type { Preferences } from './preferences.js'

const optionsSchema = z.strictObject({
  create: z.boolean().optional(),
  strategy: strategySchema.optional(),
  chat: z.boolean().optional(),
  mode: z.enum(['pi', 'local']).optional(),
  rounds: z.int().min(0).max(20).optional(),
  skillOptions: skillOptionsSchema.optional(),
  controls: modelControlsSchema.optional(),
  design: z.enum(['keep', 'reset', 'auto']).optional(),
  preferences: z.string().trim().max(2000).optional(),
  entryGrant: z.string().min(1).max(4096).optional(),
})
export type ContinueOptions = z.infer<typeof optionsSchema>

// Recovery can change inference settings but cannot grant new file, skill,
// image or execution permissions, even if an IPC caller sends extra fields.
export const resumeOptionsSchema = modelControlsSchema
  .pick({
    selectedModel: true,
    thinking: true,
    subscriptionOnly: true,
    visualReview: true,
  })
  .extend({
    skipImage: z.literal(true).optional(),
    timeout: z.int().min(1).max(3600),
    budgetMinutes: z.int().min(1).max(1440).nullable(),
  })
export type ResumeOptions = z.infer<typeof resumeOptionsSchema>

export function restoreThreads(jobs: Job[]) {
  const index = new Map(jobs.map((j) => [j.id, j]))
  for (const job of jobs) {
    if (job.threadId) continue
    let node = job
    const path = new Set<Job>()
    while (!node.threadId && !path.has(node)) {
      path.add(node)
      const parent = node.parent ? index.get(node.parent) : undefined
      if (!parent) break
      node = parent
    }
    for (const item of path) item.threadId = node.threadId ?? node.parent ?? node.id
  }
}

export function branchContext(jobs: Job[], tip: Job) {
  const turns: ConversationTurn[] = []
  const history = chain(new Map(jobs.map((j) => [j.id, j])), tip.id).reverse()
  // The selected candidate is not the archived run's final result. Its
  // knowledge stops at the same parent as its gameplay and style inputs.
  const replaced = new Set(history.filter((j) => j.forkRound).map((j) => j.parent))
  const memory = history.find((j) => j.workflow && !replaced.has(j.id))?.workflow
  // Read-only plans already appear verbatim on their turn. Don't duplicate
  // them as memory or let a discussion overwrite the last delivery notes.
  const remembered = history.find((j) => j.forkRound || (j.notes && !j.workflow?.readonly))?.notes
  if (remembered)
    turns.push({ message: '已保留的分支记忆（历史背景，非本轮指令）', status: 'memory', reply: remembered })
  const seen = new Set<string>()
  for (const job of history.slice(0, 10).reverse()) {
    const { goal, feedback } = job.task
    const guidance = job.messages?.filter((m) => m.state === 'applied').map((m) => m.text) ?? []
    const decisions: string[] = []
    if (!replaced.has(job.id))
      for (const { question, answer, delegated } of job.workflow?.answers.slice(-3) ?? []) {
        if (delegated || seen.has(question.id)) continue
        seen.add(question.id)
        decisions.push('已答「' + question.prompt.slice(0, 100) + '」：' + answer.slice(0, 160))
      }
    const input = [goal, feedback, ...decisions, ...guidance].filter(Boolean).join('\n')
    const n = job.changes?.files.length
    turns.push({
      message:
        (job.forkRound ? feedback : input)?.slice(
          job.id === tip.id && job.task.chat ? -requestLimit : -1400,
        ) || '按项目配置检查',
      status: job.status,
      reply: (replaced.has(job.id)
        ? '后续已改选人工候选，不沿用本次结论。'
        : (job.answer ?? job.outcome ?? (n != null ? '保留变更 ' + n + ' 个文件' : undefined))
      )?.slice(0, job.id === tip.id && (job.task.chat || job.workflow?.readonly) ? 10000 : 1200),
    })
  }
  return { conversation: turns, knowledge: memory?.knowledge, trails: memory?.trails }
}

export function contextFor(jobs: Job[], tip: Job): ConversationTurn[] {
  return branchContext(jobs, tip).conversation
}

export function continueTask(
  parent: Job,
  message: string,
  options: ContinueOptions,
  prefs: Preferences,
): Task {
  const {
    create: requestedCreation,
    chat,
    strategy,
    mode = 'pi',
    skillOptions,
    rounds,
    entryGrant,
    controls,
    design,
    preferences,
  } = optionsSchema.parse(options)
  const text = z.string().trim().max(requestLimit).parse(message)
  if (mode === 'local' && chat) throw Error('本地回放不解释自然语言，请切换到 Pi。')
  const t = parent.task
  const source = snapshotOf(parent)
  const create = (requestedCreation ?? creating(parent)) && mode === 'pi' && !chat && rounds !== 0
  if (!source.site && !chat && !create) throw Error('先选择项目，再让我检查或修改游戏。')
  if (mode === 'pi' && !chat && !source.config && !text && !t.goal) throw Error('请先输入改进目标。')
  const model = controls
    ? { ...selectedFields(controls.selectedModel), subscriptionOnly: controls.subscriptionOnly }
    : t.mode === 'pi'
      ? { provider: t.provider, model: t.model, subscriptionOnly: t.subscriptionOnly }
      : selectedFields(prefs.selectedModel)
  const imageMode = controls?.imageMode ?? prefs.imageMode
  return {
    ...source,
    ...(create && {
      create: true,
      access: source.access ?? (source.config || source.edit ? undefined : 'auto'),
    }),
    mode,
    rounds: mode === 'local' && !source.config ? 0 : (rounds ?? prefs.rounds),
    browser: t.browser ?? prefs.browser,
    video: t.video ?? prefs.video,
    budgetMinutes: t.budgetMinutes ?? prefs.budgetMinutes ?? undefined,
    ...(mode === 'pi'
      ? {
          ...model,
          thinking: controls?.thinking ?? t.thinking ?? prefs.thinking,
          visualReview: controls?.visualReview ?? prefs.visualReview,
          chat,
          strategy: !chat ? strategy : undefined,
          playMode: !chat ? controls?.playMode : undefined,
          design: !chat ? design : undefined,
          preferences: !chat ? preferences : undefined,
          entryGrant: !chat && source.config ? entryGrant : undefined,
          timeout: t.timeout ?? prefs.timeout,
          skillOptions: skillOptions ?? prefs.skillOptions,
          imageMode,
          ...(imageMode !== 'off' && t.imageModel
            ? { imageProvider: t.imageProvider, imageModel: t.imageModel }
            : {}),
          goal: !chat && !source.config ? text || t.goal : undefined,
          feedback: chat || source.config ? text || undefined : undefined,
        }
      : { feedback: text || undefined }),
  }
}
