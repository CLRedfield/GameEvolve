import { createHash } from 'node:crypto'
import { pinFirstStage, sealVersion, type Index, type Version } from './storage/versions.js'
import type { Status } from './core/contracts.js'
import { resources, session } from './storage/runtime.js'
import { storage } from './storage/layout.js'
import { strategySchema } from './agent/contracts.js'
import { randomUUID } from 'node:crypto'
import { resolve, join, dirname, basename } from 'node:path'
import { z } from 'zod'
import { skillOptionsSchema } from './skill-options.js'
import { imageModeSchema, thinkingSchema, visualReviewSchema } from './model-controls.js'
import { OptionsSchema, type RunHooks } from './core/contracts.js'
import { execute } from './core/index.js'
import { writeReport } from './report/html.js'

export const TaskSchema = OptionsSchema.omit({ output: true })
  .extend({
    strategy: strategySchema.optional(),
    chat: z.boolean().optional(),
    skillOptions: skillOptionsSchema.optional(),
    provider: z.string().min(1).max(120).optional(),
    model: z.string().min(1).max(180).optional(),
    thinking: thinkingSchema.optional(),
    subscriptionOnly: z.boolean().optional(),
    imageProvider: z.string().min(1).max(120).optional(),
    imageModel: z.string().min(1).max(180).optional(),
    imageMode: imageModeSchema.optional(),
    visualReview: visualReviewSchema.optional(),
    vfxSkill: z.boolean().optional(),
    extraSkills: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i))
      .max(64)
      .optional(),
    smallScreen: z.boolean().optional(),
    artGuide: z.string().trim().max(2000).optional(),
    uiSkill: z.boolean().optional(),
    feedbackSkill: z.boolean().optional(),
    timeout: z.int().min(1).max(3600).optional(),
  })
  .superRefine((task, ctx) => {
    if (task.create && (task.chat || task.mode !== 'pi' || task.rounds === 0 || (!task.goal && !task.config)))
      ctx.addIssue({ code: 'custom', message: '创造模式需要游戏构想、在线模型和至少一轮制作额度。' })
    if (
      !task.site &&
      ((!task.chat && !task.create) ||
        task.config ||
        task.edit ||
        task.entryGrant ||
        (task.access && !task.create))
    )
      ctx.addIssue({ code: 'custom', message: '请先选择游戏项目，或切换到仅聊天。' })
    if (task.chat && (task.mode !== 'pi' || !task.feedback))
      ctx.addIssue({ code: 'custom', message: '仅 Pi 支持对话，请输入问题。' })
    if (
      !!task.imageProvider !== !!task.imageModel ||
      (task.imageModel && (task.imageMode === 'off' || task.mode !== 'pi')) ||
      (task.imageMode && task.imageMode !== 'off' && task.mode !== 'pi')
    ) {
      ctx.addIssue({
        code: 'custom',
        message: '仅 Pi 支持生图；指定服务时请同时设置提供方与模型，并打开生图策略。',
      })
    }
  })
export type Task = z.infer<typeof TaskSchema>
// A retained copy is a sibling experiment, not another project. Flatten the
// lineage so repeated runs do not eventually hit the Windows path limit.
export const experimentName = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[a-f\d]{8}$/
export function experiments(site: string) {
  const source = resolve(site)
  const previous = dirname(source)
  const parent = dirname(previous)
  return ['play', 'input'].includes(basename(source)) &&
    experimentName.test(basename(previous)) &&
    basename(parent) === '.gameevolve'
    ? parent
    : join(previous, '.gameevolve')
}
export const outputFor = (site: string) =>
  join(
    storage?.history ?? experiments(site),
    new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8),
  )

type Execute = (
  task: Task,
  output: string,
  root: string,
  signal: AbortSignal,
  log: (line: string) => void,
  hooks?: RunHooks,
) => Promise<Status>

// All entry points, including offline branches, use one worker lease.
// Pin the engine-verified bytes before a model summary or an interactive
// pause can expose the working directory to external edits.
export function managed(execute: Execute): Execute {
  return (task, output, root, signal, log, hooks = {}) =>
    resources(hooks.origin ?? task.site, hooks.policy, signal, log, async (active) => {
      const paths = storage
      if (!paths) return execute(task, output, root, active, log, hooks)
      let revision: { edits: Index; input: string } | undefined
      let verified = false
      let first = false
      let archived: { source: NonNullable<typeof revision>; version: Version } | undefined
      const seal = async (source: NonNullable<typeof revision>) => {
        if (archived?.source === source) return archived.version
        const version = await sealVersion(
          paths,
          output,
          source.edits,
          source.input,
          !!task.create &&
            !task.edit &&
            (!task.config || !!hooks.inheritAccess) &&
            hooks.policy?.writeMode !== 'direct',
        )
        archived = { source, version }
        return version
      }
      const archive = async (status: Status) => {
        if (!revision || (status === 'failed' && (!verified || !revision.edits.size))) return
        active.throwIfAborted()
        const version = await seal(revision)
        active.throwIfAborted()
        await hooks.sealed?.(version, status)
        if (status === 'failed') log('已归档中断前通过复测的改动，可以导出副本或从这里继续。')
      }
      const taskHooks: RunHooks = {
        ...hooks,
        stageVerified: async (project, engine) => {
          if (!revision || !task.create || !project.production?.proofs.length) return
          // A pause, cancellation, or subsequent planning failure must not
          // make an accepted stage dependent on a future model response.
          const version = await seal(revision)
          if (!first && engine === 'web') {
            await pinFirstStage(output, version.after, project.scenarios[0])
            first = true
            hooks.firstPlayable?.()
            log('本次首个可玩版本已归档，后续制作不会改动这个版本。')
          }
          await hooks.stageVerified?.(project, engine)
        },
        checkpoint: (ok) => {
          verified = ok
          hooks.checkpoint?.(ok)
        },
        changes: (stats, current, input) => {
          verified = false
          if (current && input)
            revision = {
              input,
              edits: new Map(
                stats.files.map(({ path }) => [
                  path,
                  createHash('sha256').update(current[path]).digest('hex'),
                ]),
              ),
            }
          hooks.changes?.(stats)
        },
      }
      let result: Status
      try {
        result = await execute(task, output, root, active, log, taskHooks)
      } catch (error) {
        // A lost connection in a later stage must not strand an independently
        // verified earlier edit. Never trigger direct delivery on this path.
        if (!active.aborted)
          await archive('failed').catch(() => log('未能校验并归档中断前的副本，请先检查保存点。'))
        throw error
      }
      active.throwIfAborted()
      await archive(result)
      return result
    }, hooks.usage)
}
export const run = managed(perform)
async function perform(
  task: Task,
  output: string,
  root: string,
  signal: AbortSignal,
  log: (line: string) => void,
  hooks: RunHooks = {},
) {
  const {
    strategy: interaction,
    chat,
    skillOptions,
    provider,
    model,
    thinking,
    subscriptionOnly,
    imageProvider,
    imageModel,
    imageMode,
    visualReview,
    vfxSkill,
    extraSkills,
    timeout,
    smallScreen,
    artGuide,
    uiSkill,
    feedbackSkill,
    ...options
  } = TaskSchema.parse(task)
  signal.throwIfAborted()
  const strategy = imageMode ?? (imageModel ? 'always' : 'auto')
  const deadline = performance.now() + (options.budgetMinutes ?? Infinity) * 60_000
  const agent =
    options.mode === 'pi'
      ? new (await import('./pi/index.js')).PiModel({
          provider,
          model,
          thinking,
          subscriptionOnly,
          imageProvider,
          imageModel,
          imageMode: strategy,
          approveImage: hooks.approveImage,
          progress: hooks.progress,
          remainingMs: () => deadline + (hooks.controller?.waitMs ?? 0) - performance.now(),
          vfxSkill,
          extraSkills,
          smallScreen,
          artGuide,
          uiSkill,
          feedbackSkill,
          timeout,
          skillsRoot: join(root, 'skills'),
          snapshot: log,
          lessons: hooks.lessons,
          skillOptions,
          conversation: hooks.conversation,
          signal,
          log,
        })
      : undefined
  if (chat && agent) {
    log('正在阅读当前会话，回答问题 · 不修改项目')
    const answer = await agent.answer(options.feedback!, hooks.references)
    signal.throwIfAborted()
    hooks.answer?.(answer)
    return 'passed' as const
  }
  const focus = agent && hooks.resolveFocus ? await hooks.resolveFocus() : hooks.focus
  if (focus) log('已附实机标注 · ' + focus.description)
  let receipt: Record<string, unknown> | undefined
  const status = await execute(
    { ...options, output },
    {
      model: agent,
      planner: agent?.planner,
      strategy: interaction,
      ...hooks,
      visualReview: hooks.policy?.writeMode === 'direct' ? 'blind' : visualReview,
      focus,
      receipt: (record) => {
        receipt = record
        hooks.receipt?.(record)
      },
      imageMode: strategy,
      signal,
      log,
      report: (directory, data) => writeReport(join(root, 'resources'), directory, data),
    },
  )
  // A single delivery note per completed desktop run, never per checkpoint.
  if (agent && receipt && hooks.outcome && !signal.aborted) {
    if (
      session.getStore()?.remaining?.() === 0 ||
      performance.now() >= deadline + (hooks.controller?.waitMs ?? 0)
    ) {
      log('已用完本次预算，直接使用本地实测结果，不再请求总结。')
      return status
    }
    log('总结本次工作 · 核对保留版本和实测范围')
    try {
      const wf = hooks.controller?.current
      const result = await agent.summarize({
        ...receipt,
        ...(wf && { request: wf.goal, answers: wf.answers.slice(-6), actions: wf.steps.slice(-12) }),
      })
      signal.throwIfAborted()
      hooks.outcome(result.reply)
      hooks.notes?.(result.notes)
      if (result.lesson) hooks.suggest?.(result.lesson)
    } catch {
      signal.throwIfAborted()
      log('总结暂不可用，已保留本地核验摘要')
    }
  }
  return status
}
