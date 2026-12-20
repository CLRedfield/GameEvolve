import { createHmac, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { eventSchema, patterns, maxEvents, type Experience } from '../agent/experience.js'
import { draftSchema, type SkillDraft } from '../agent/lessons.js'

const methodChecks: Record<Experience['method'], string> = {
  token: '先列出共享变量的使用范围，对照主视口与最窄视口，排除其他控件被连带影响。',
  layout: '先测真实边界与命中区域，再调父容器的约束和间距，复测长文本、边缘位置和焦点。',
  logic: '定位输入到状态变化的最小路径，用成功与失败两组相同起点的操作复测，不调整计分或观测口来掩盖问题。',
  artwork: '固定动作、视口和采样时机，对照同一关键帧并检查交互遮挡，不以示意图替代实际运行结果。',
  content: '先找出运行时实际加载的配置，核对引用、边界值与最终显示内容，避免只改未使用的副本。',
  mixed: '拆分可以独立验证的改动，分别验证后再联动，记录能单独撤回的最小修改。',
}
// Local-only proof of independent observations. Do not persist or transmit
// project names as part of the learning ledger. v1.1 anonymous rows still count
// in descriptive totals but cannot establish independent replications.
const record = eventSchema.extend({
  project: z
    .string()
    .regex(/^[a-f0-9]{24}$/)
    .optional(),
  run: z.string().uuid().optional(),
})
export const ledgerSchema = z.array(record).max(maxEvents)
export type Ledger = z.infer<typeof ledgerSchema>
export function recordTrial(prior: Ledger, events: Experience[], site: string, salt: string = randomUUID()) {
  let path = resolve(site)
  try {
    path = realpathSync.native(path)
  } catch {
    /* A moved project still has its original root. */
  }
  const project = createHmac('sha256', salt)
    .update(process.platform === 'win32' ? path.toLowerCase() : path)
    .digest('hex')
    .slice(0, 24)
  const run = randomUUID()
  return {
    learningSalt: salt,
    experience: [...prior, ...events.map((e) => ({ ...e, project, run }))].slice(-maxEvents),
  }
}
export function anonymous(ledger: Ledger): Experience[] {
  return ledger.map(({ engine, topic, method, result }) => ({ engine, topic, method, result }))
}
export function suggestions(ledger: Ledger) {
  const groups = new Map<string, { projects: Set<string>; runs: Set<string> }>()
  for (const e of ledger) {
    if (!e.project || !e.run || e.result !== 'verified') continue
    const key = [e.engine, e.topic, e.method].join('-')
    const g = groups.get(key) ?? { projects: new Set<string>(), runs: new Set<string>() }
    g.projects.add(e.project)
    g.runs.add(e.run)
    groups.set(key, g)
  }
  return patterns(ledger).map((p) => {
    const key = [p.engine, p.topic, p.method].join('-')
    const proofs = groups.get(key)
    const projects = proofs?.projects.size ?? 0
    const runs = proofs?.runs.size ?? 0
    let draft: SkillDraft | undefined
    if (projects >= 2 && runs >= 3 && !p.regressed && p.verified >= 3 * p.missed) {
      const [topic, method] = p.title.split(' · ')
      const engine = p.engine === 'web' ? 'Web' : 'Unity'
      draft = draftSchema.parse({
        name: 'tested-' + key,
        description:
          engine + ' 游戏出现「' + topic + '」问题时的诊断、试改与回归检查。仅适用于能复现的相同问题。',
        triggers: [topic, engine + ' ' + topic],
        instructions: [
          '## 适用范围',
          '限 ' +
            engine +
            '。在 ' +
            projects +
            ' 个本地项目的 ' +
            runs +
            ' 次独立任务中观察到相关改善，不说明因果，也不是更改其他项目的授权。',
          '## 方法',
          '1. 固定入口、视口、操作序列和可用的随机种子，先复现「' + topic + '」并建立对照。',
          '2. ' + p.detail,
          '3. 仅在当前证据支持时尝试「' + method + '」，只修改已授权文件，不改变目标、断言或观测接口。',
          '4. ' + methodChecks[p.method],
          '5. 独立重放同一路线，对照原版本及未修改的状态。目标未达到、结果不可复现或其他功能退步时，不采纳，并说明原因。',
        ].join('\n'),
      })
    }
    return { ...p, projects, runs, draft }
  })
}
export type Suggestion = ReturnType<typeof suggestions>[number]
