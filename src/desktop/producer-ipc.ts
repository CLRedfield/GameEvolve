import type { BrowserWindow } from 'electron'
import { compareStages } from '../studio/stage-diff.js'
import { privateText } from '../adapters/project.js'
import { recipeId } from '../core/recipe.js'
import { current } from '../routes.js'
import { validateSource } from '../studio/delivery.js'
import {
  nextEpisode,
  producerAction,
  producerPlan,
  stageAt,
  stageLabels,
  targetText,
  type ProducerPlan,
  type ProducerInput,
} from '../studio/producer.js'
import { archiveDigest } from './fork.js'
import { confirm } from './settings-ipc.js'
import type { Expose } from './shared.js'
import type { Workshop } from './workshop.js'

export function registerProducer(win: BrowserWindow, work: Workshop, expose: Expose) {
  const { store } = work
  async function authorize(
    plan: ProducerPlan,
    index: number,
    calls: number,
    spent: number,
    revision?: string,
  ) {
    const online = plan.steps.slice(index).some((s) => s.kind === 'improve')
    const prefs = store.data.prefs
    if (online) {
      if (prefs.localOnly) throw Error('仅本地模式下不能授权模型改进。')
      const models = await (await import('../pi/index.js')).listModels()
      if (!models.some((m) => m.subscription && m.vision && m.provider + ':' + m.id === plan.model))
        throw Error('所选订阅模型不可用；不会自动换到其他模型或收费 API。')
    }
    const stages = Array.from({ length: plan.steps.length + 1 }, (_, i) => stageAt(plan, i))
    return confirm(
      win,
      index || spent ? '继续制作计划？' : '确认制作计划并新建独立分支？',
      [
        '目标：' + plan.goal,
        '剩余运行时间 ' +
          Math.ceil((plan.minutes * 60000 - spent) / 1000) +
          ' 秒。只从归档版制作和导出，不写回原工程。',
        online
          ? '指定订阅 ' +
            plan.model +
            ' · 最多再调用 ' +
            (plan.maxCalls - calls) +
            ' 次（含重试）。将发送阶段说明、相关代码、画面与项目上下文，不生图。'
          : '只在本地回放，不调用模型。',
        ...stages
          .slice(index)
          .map(
            (s, i) =>
              index +
              i +
              1 +
              '. ' +
              stageLabels[s.kind] +
              ' · ' +
              s.instruction +
              (s.rounds ? '（' + s.rounds + ' 轮）' : '') +
              (s.review ? ' · 人工验收' : ''),
          ),
        revision && '重做说明：' + revision,
        '最低断言数：' + plan.minChecks,
        plan.bothOutcomes && '胜利与失败均须稳定复现。',
        targetText(plan.target),
        '仅通过的阶段可自动推进。失败、额度不足或中断会停止，不自动补发。',
      ]
        .filter(Boolean)
        .join('\n'),
      '授权执行',
    )
  }
  function checkpoint(id: string, plan: ProducerPlan, expected?: ProducerInput) {
    return work.run(id, async ({ job, project, digest, signal }) => {
      validateSource(project, plan)
      const input = { id, digest, recipe: recipeId(project) }
      if (
        (expected && (input.digest !== expected.digest || input.recipe !== expected.recipe)) ||
        (job.archiveDigest && job.archiveDigest !== (await archiveDigest(job.output)))
      )
        throw Error('保存点、配置或实测报告已变化，请重新核对。')
      signal.throwIfAborted()
      return input
    })
  }
  expose('stageDiff', async (id) => {
    const { job, paths } = work.version(id)
    const e = job.producer
    if (!e?.proof || e.proof.id !== id) throw Error('该阶段没有已核对的保存点。')
    const source = e.index === e.plan.steps.length ? store.producer.origin(e) : e.input
    const original = work.version(source.id).job
    if (job.threadId !== original.threadId) throw Error('制作起点不属于本项目。')
    return compareStages(
      paths,
      { output: original.output, digest: source.digest },
      { output: job.output, digest: e.proof.digest },
    )
  })
  expose('produce', async (id, raw) => {
    const parsed = producerPlan.safeParse(raw)
    if (!parsed.success)
      throw Error('制作计划无效，请检查目标、轮数与预算。' + parsed.error.issues[0].message)
    const plan = parsed.data
    if (privateText.test(JSON.stringify(plan))) throw Error('计划中含有疑似凭据，请移除后再开始。')
    if (plan.maxCalls > store.data.prefs.maxCalls) throw Error('计划总调用次数不能超过设置中的上限。')
    const job = store.job(id)
    const branch = current(store.data.books![job.threadId ?? id])
    if (branch.tip !== id) throw Error('请从分支末尾启动；旧版本请先开分支。')
    const input = await checkpoint(id, plan)
    if (!(await store.study(() => authorize(plan, 0, 0, 0)))) return null
    if (win.isDestroyed()) throw Error('窗口已关闭，未启动新任务。')
    return store.producer.start(job, plan, input, branch.id)
  })
  expose('productionAction', async (id, raw) => {
    const action = producerAction.parse(raw)
    if (privateText.test(JSON.stringify(action))) throw Error('请移除疑似凭据。')
    const job = store.job(id)
    const e = store.producer.cursor(job)
    if (action.kind === 'cancel') {
      if (
        !(await store.study(() =>
          confirm(win, '终止此制作计划？', '保留已有任务、实测记录与工程副本，不再推进。', '终止计划'),
        ))
      )
        return null
    } else if (action.kind === 'resume' || action.kind === 'approve' || action.kind === 'retry') {
      if (action.kind === 'approve' && e.index === e.plan.steps.length) {
        if (!e.proof || e.phase !== 'review') throw Error('该阶段尚未通过独立复测。')
        await checkpoint(id, e.plan, e.proof)
      } else {
        const next = nextEpisode(e, action.kind === 'retry' ? action.note : undefined)
        await checkpoint(next.input.id, e.plan, next.input)
        if (
          e.plan.steps.slice(next.index).some((s) => s.kind === 'improve') &&
          !(await store.study(() => authorize(e.plan, next.index, e.calls, e.spentMs, next.revision)))
        )
          return null
      }
    }
    if (win.isDestroyed()) throw Error('窗口已关闭，未启动新任务。')
    return store.producer.action(job, action)
  })
}
