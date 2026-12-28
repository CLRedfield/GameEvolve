import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { identify, privateText } from '../adapters/project.js'
import { ProjectSchema, type Project, type Evidence } from '../core/contracts.js'
import { recipeId } from '../core/recipe.js'
import { stateAndTextChecks, matches } from '../core/criteria.js'
import type { Job } from '../desktop/shared.js'
import { plainPath, type Layout } from '../storage/layout.js'
import { changedFiles } from './stage-diff.js'
import { replayContract } from '../agent/production.js'
import type { Criteria } from '../core/targets.js'
import { diagnose } from './inspect.js'
import { checkoutDigest, loadIndex, withVersion, type Version } from '../storage/versions.js'
import { doubleCheck } from './suite.js'
import { proofSchema, stageAt, targetText, type ProducerPlan, type Proof } from './producer.js'

export async function archivedProject(output: string) {
  return ProjectSchema.parse(JSON.parse(await readFile(plainPath(join(output, 'project.json')), 'utf8')))
}
export function validateSource(project: Project, plan: ProducerPlan) {
  if (project.questions.length) throw Error('此版本依赖看图问答，不能用本地交付验收代替。')
  const t = plan.target
  if (!t) return
  const route = project.scenarios.find((s) => s.id === t.scenario)
  if (!route?.steps.some((f) => f.id === t.step)) throw Error('交付目标指定的回放路线或步骤不存在。')
  if (!route.state) throw Error('这条路线没有配置只读状态接口，无法验收指定字段。')
}
export function verifyDelivery(plan: ProducerPlan, replays: Awaited<ReturnType<typeof doubleCheck>>) {
  if (!replays.ok) {
    const issue = replays.first.issues[0] ?? replays.second.issues[0]
    throw Error(
      '独立复测未通过：' +
        (replays.errors[0] ??
          (issue ? issue.scenario + ' / ' + issue.step + ' · ' + issue.kind : '存在未解决的问题。')),
    )
  }
  if (plan.target) return verifyReading(plan.target, replays.first.captures, replays.second.captures)
}

export function verifyReading(
  t: NonNullable<ProducerPlan['target']>,
  first: Evidence['captures'],
  second: Evidence['captures'],
) {
  const results = [first, second].map((captures) => {
    const fields = captures
      .find((c) => c.scenario === t.scenario)
      ?.frames.find((f) => f.step === t.step)?.state
    const value = fields && Object.hasOwn(fields, t.field) ? fields[t.field] : undefined
    if (value === undefined) throw Error('交付目标未达到：' + targetText(t) + '；实测缺少字段。')
    if (value !== null && typeof value === 'object') throw Error('指定字段不是单个数字、文字或布尔值。')
    const label = JSON.stringify(value)
    if (privateText.test(label)) throw Error('实测字段疑似包含凭据，不作为交付记录。')
    if (!matches(t, value))
      throw Error('交付目标未达到：' + targetText(t) + '；实测 ' + label.slice(0, 200) + '。')
    return label
  })
  if (results[0] !== results[1]) throw Error('两次复测的交付目标读数不一致。')
  return results[0].length <= 200 ? results[0] : results[0].slice(0, 199) + '…'
}

// Run inside the worker's lease, only after sealing. Failures here stop
// advancement, not the user's ability to inspect an otherwise playable job.
export async function proveStage(
  paths: Layout,
  job: Job,
  version: Version,
  origin: { output: string; digest: string },
  inherited: Criteria | undefined,
  signal: AbortSignal,
  log: (s: string) => void,
): Promise<Proof> {
  const e = job.producer!
  const stage = stageAt(e.plan, e.index)
  const point = job.quality?.retained
  if (!job.checkpoint || !point || point.issues) throw Error('没有完整的实机保存点，或仍有未解决的回归。')
  const [project, base] = await Promise.all([
    archivedProject(job.output),
    archivedProject(join(job.output, 'seed')),
  ])
  validateSource(project, e.plan)
  if (
    !isDeepStrictEqual(base.production, project.production) ||
    !base.scenarios.every((prior) => project.scenarios.some((s) => isDeepStrictEqual(s, prior))) ||
    !base.checks.every((prior) => project.checks.some((c) => isDeepStrictEqual(c, prior)))
  )
    throw Error('本阶段改变了原来的回归路线或检查项。请通过需求变更单独验收。')
  const files = changedFiles(version.before, version.after).length
  const editing = stage.kind === 'improve'
  if (!editing && files) throw Error('本地回归产生了文件差异，不能交付。')
  if (editing && !files) throw Error('没有保留可验证的文件改动，不能把原版当成改进。')
  const contract = replayContract(project, job.workflow?.guards ?? inherited)
  const checks = project.scenarios.reduce((n, s) => n + stateAndTextChecks(project, s, contract), 0)
  const proof: Proof = {
    id: job.id,
    digest: checkoutDigest(version.after),
    recipe: recipeId(project),
    contract,
    scenes: project.scenarios.length,
    steps: point.steps,
    checks,
    files,
    repeats: 0,
  }
  if (proof.steps !== project.scenarios.reduce((n, s) => n + s.steps.length, 0))
    throw Error('实测操作没有覆盖所有回归步骤。')
  if (!editing && proof.digest !== e.input.digest) throw Error('回归副本与计划输入不一致。')
  if (stage.kind === 'delivery') {
    const base = await loadIndex(origin.output, 'play')
    if (checkoutDigest(base) !== origin.digest) throw Error('计划原始保存点无法核实。')
    proof.netFiles = changedFiles(base, version.after).length
    if (checks < e.plan.minChecks)
      throw Error('回归只有 ' + checks + ' 条状态与文案断言，未达到要求的 ' + e.plan.minChecks + ' 条。')
    log('从封存版本还原独立副本，逐条路线重新运行两次。')
    await withVersion(
      paths,
      job.output,
      async (site, digest) => {
        if (digest !== proof.digest || (await identify(site)).engine !== 'web')
          throw Error('交付副本已变化或不是 Web 游戏。')
        const tests = await doubleCheck(
          { site, signal, temp: paths.temp, channel: job.task.browser ?? 'chrome', agreement: contract },
          project,
        )
        proof.observation = verifyDelivery(e.plan, tests)
        job.inspection = diagnose(project, digest, tests.first, tests.second, contract)
        const passed = job.inspection.routes.filter((s) => s.passed)
        if (e.plan.bothOutcomes && !(passed.some((s) => s.wins) && passed.some((s) => s.losses)))
          throw Error('未在稳定回放中同时观察到明确的胜利与失败状态。')
        proof.repeats = 2
      },
      signal,
    )
  }
  signal.throwIfAborted()
  log(
    '制作验收 · ' +
      proof.scenes +
      ' 条路线 / ' +
      proof.steps +
      ' 步 / ' +
      checks +
      ' 条状态与文案断言 · ' +
      proof.digest.slice(0, 12),
  )
  return proofSchema.parse(proof)
}
