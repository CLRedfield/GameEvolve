import { randomInt } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { sha256 } from '../storage/files.js'
import { join } from 'node:path'
import { z } from 'zod'
import type { Evidence, Issue, Project } from '../core/contracts.js'
import type { Ask } from './client.js'
import type { VisualScope } from '../skill-options.js'

interface Shot {
  scenario: string
  step: string
  image: string
}

function flatten(evidence: Evidence): Shot[] {
  return evidence.captures.flatMap((c) =>
    c.frames.map((f) => ({
      scenario: c.scenario,
      step: f.step,
      image: f.image,
    })),
  )
}

/** The editor gets a focused set; the judge below sees every scene and step. */
export function sample(evidence: Evidence): Shot[] {
  const frames = flatten(evidence)
  if (!frames.length) throw new Error('没有可评审的实机画面')
  if (frames.length <= 8) return frames
  const affected = frames.filter((f) =>
    evidence.issues.some((i) => f.scenario === i.scenario && f.step === i.step),
  )
  const picks = new Set(affected.slice(0, 8))
  for (let i = 0; i < 8 && picks.size < 8; i++) picks.add(frames[Math.round((i * (frames.length - 1)) / 7)])
  return frames.filter((f) => picks.has(f))
}

// Opening a menu, resetting a game and repeating a check can produce the
// exact same pixels. Deduplicate only the editor's input, never a blind pair.
export async function editorShots(
  output: string,
  evidence: Evidence,
  signal?: AbortSignal,
  focus?: Pick<Shot, 'scenario' | 'step'>,
) {
  const groups = new Map<string, { image: string; frames: Pick<Shot, 'scenario' | 'step'>[] }>()
  const sampled = sample(evidence)
  const target =
    focus && flatten(evidence).find((s) => s.scenario === focus.scenario && s.step === focus.step)
  const frames = target ? [target, ...sampled.filter((s) => s.image !== target.image)].slice(0, 8) : sampled
  for (const shot of frames) {
    signal?.throwIfAborted()
    const [image] = imagesFor(output, [shot], null)
    const file = await lstat(image)
    if (!file.isFile() || file.nlink !== 1 || file.size > 48 * 1024 * 1024)
      throw Error('实机截图无效或过大。')
    const key = await sha256(image, signal)
    const group = groups.get(key) ?? { image, frames: [] }
    group.frames.push({ scenario: shot.scenario, step: shot.step })
    groups.set(key, group)
  }
  return [...groups.values()]
}

export function imagesFor(output: string, frames: Pick<Shot, 'image'>[], reference: string | null): string[] {
  const paths = frames.map((f) => f.image)
  if (reference) paths.push(reference)
  return paths.map((path) => {
    if (path.split('/').some((p) => !p || /[:\\]|[. ]$/.test(p))) throw new Error('画面路径不合法')
    return join(output, path)
  })
}

/** Blind reading is separate from art direction: never send expected answers or frame labels. */
async function readQuestions(ask: Ask, project: Project, output: string, evidence: Evidence) {
  const tasks = flatten(evidence).flatMap((frame) =>
    project.questions.filter((q) => q.step === frame.step).map((question) => ({ frame, question })),
  )
  for (let i = tasks.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[tasks[i], tasks[j]] = [tasks[j], tasks[i]]
  }
  const issues: Issue[] = []
  for (let i = 0; i < tasks.length; i += 8) {
    const batch = tasks.slice(i, i + 8)
    const { answers } = await ask(
      z.strictObject({ answers: z.array(z.string()).length(batch.length) }),
      '请按顺序只根据第 i 张画面回答第 i 个问题。只写答案本身；看不清回答“不确定”。',
      { questions: batch.map((t) => t.question.prompt) },
      imagesFor(
        output,
        batch.map((t) => t.frame),
        null,
      ),
    )
    batch.forEach(({ frame, question }, n) => {
      if (answers[n].trim().toLowerCase() !== question.answer.trim().toLowerCase()) {
        issues.push({
          scenario: frame.scenario,
          step: frame.step,
          probe: question.prompt,
          kind: 'answer',
          message: question.prompt,
          actual: answers[n],
          target: question.answer,
        })
      }
    })
  }
  return issues
}

function verdict(count: number, comparison: boolean, criteria: string[], redesign: boolean) {
  const text = z.string().trim().min(1)
  const frame = z.int().min(1).max(count)
  const findings = z
    .array(
      z.strictObject({
        frame,
        category: z.enum(['构图', '信息', '状态', '材质', '色彩', '反馈', '其他']),
        evidence: text,
        goal: text,
      }),
    )
    .max(24)
  return z
    .strictObject({
      observations: z
        .array(
          z.strictObject({
            frame,
            criterion: z.enum(criteria),
            ...(redesign && comparison ? { composition: z.enum(['recomposed', 'similar', 'unclear']) } : {}),
            ...(comparison ? { loss: z.enum(['none', 'A', 'B', 'both']).optional() } : {}),
            a: text,
            b: comparison ? text : z.null(),
            choice: z.enum(comparison ? ['A', 'B', 'tie', 'insufficient'] : ['tie', 'insufficient']),
          }),
        )
        .length(count),
      summary: text,
      findings_a: findings,
      findings_b: comparison ? findings : findings.max(0),
    })
    .superRefine(({ observations }, ctx) => {
      if (new Set(observations.map((item) => item.frame)).size !== count) {
        ctx.addIssue({ code: 'custom', message: '每帧都必须有且仅有一条观察' })
      }
      for (const item of observations) {
        if ((item.choice === 'A' || item.choice === 'B') && item.a === item.b) {
          ctx.addIssue({ code: 'custom', message: '无可观察差异不得判胜' })
        }
      }
    })
}

function consensus(votes: Iterable<string>) {
  const results = new Set(votes)
  results.delete('tie')
  if (results.size === 1 && results.has('candidate')) return 'candidate'
  if (results.size === 1 && results.has('best')) return 'best'
  return 'tie'
}

async function compare(
  ask: Ask,
  project: Project,
  output: string,
  candidate: Shot[],
  previous: Shot[],
  offset: number,
  scope?: VisualScope,
) {
  const paired = previous.length > 0
  const { version, name, brief, rules, palette, refinements, reference } = project.style
  const criteria = [
    'goal',
    'brief',
    'palette',
    ...rules.map((_, i) => 'rules[' + i + ']'),
    ...refinements.map((_, i) => 'refinements[' + i + ']'),
  ]
  const data = {
    goal: project.goal,
    style: { version, name, brief, rules, palette, refinements },
    playerPreference: refinements.findLast((r) => r.startsWith('玩家反馈：')),
    sceneGroups: candidate.map((f) => candidate.findIndex((other) => other.scenario === f.scenario) + 1),
    framesPerGroup: candidate.length,
    hasReference: !!reference,
  }
  const schema = verdict(candidate.length, paired, criteria, scope === 'large')
  const inspect = async (swap: boolean) => {
    const frames = swap ? previous.concat(candidate) : candidate.concat(previous)
    const identical = new Set<number>()
    const result = await ask(
      schema,
      [
        '作为匿名评审，只判断像素中可观察的构图、信息辨识、状态、材质、色彩和反馈，对照目标与统一美术方向。',
        ...(scope === 'large'
          ? [
              '本轮目标是高品质整屏重构，遵循当前定型风格与长期偏好，保留功能、信息和硬约束。不可因为变化幅度大就判胜。' +
                (paired
                  ? '逐帧标注 composition：相对另一组，主区域位置或信息层级实质变化为 recomposed，仅装饰、间距、色彩等变化为 similar，无法判明为 unclear。写出区域与位置证据。'
                  : ''),
            ]
          : []),
        '以目标、最新玩家偏好 playerPreference 和当前版风格卡为准；核验已采纳修订。不得牺牲已有可读性和操作区。参考图若有则在最后，不参加比较。',
        '实际字号、对比度和点击区由宿主测量，硬性下限优先于风格卡数字；不要因比旧样式文字更大而单独判差，只看真实可读性、层级、裁切与遮挡。',
        '每组帧号从 1 开始，sceneGroups 同号为同场景。逐帧在 observations 选择具体 criterion（规则和修订下标从 0 开始），注明各自的画面位置及可见事实。',
        '只列有依据的问题、画面证据和验收目标。不得猜测声音、帧率、源码。空白、看不清或缺证据时选 insufficient，不能推定通过。',
        paired
          ? '先 A 组再 B 组，逐帧对应。两组都有的不足用同帧同分类分别记录；美术打磨建议不是退步。若一组相对另一组出现明确的裁切、遮挡、功能信息缺失、辨识或反馈退步，在该帧 loss 填退步组 A 或 B（互有损失填 both，无损填 none），并写出位置和证据。明显更好且无退步才选 A 或 B；无明显优劣且无退步才选 tie。不得根据顺序猜测哪个更新。'
          : '仅有 A 组。寻找影响目标的具体缺陷，记录至 findings_a，无问题则空。findings_b 为空，b 为 null，证据充分时 choice 填 tie。',
      ].join('\n'),
      data,
      imagesFor(output, frames, reference),
      (images) => {
        for (let i = 0; i < previous.length; i++) {
          if (images[i].data === images[i + previous.length].data) identical.add(i + 1)
        }
      },
    )
    const candidate_label = swap ? 'B' : 'A'
    const votes = result.observations
      .sort((a, b) => a.frame - b.frame)
      .map(({ frame, choice }) => {
        if (choice === 'tie' || choice === 'insufficient') return choice
        if (identical.has(frame)) return 'insufficient'
        return choice === candidate_label ? 'candidate' : 'best'
      })
    const preference = consensus(votes)
    const winner =
      preference === 'tie' ? 'tie' : preference === 'candidate' ? candidate_label : swap ? 'A' : 'B'
    return { ...result, offset, candidate_label, votes, winner, preference }
  }

  const first = paired && randomInt(2) === 1
  const judgments = [await inspect(first)]
  if (paired) judgments.push(await inspect(!first))
  return judgments
}

export async function review(
  ask: Ask,
  project: Project,
  output: string,
  evidence: Evidence,
  best?: Evidence,
  scope?: VisualScope,
  questionsOnly = false,
) {
  const candidate = flatten(evidence)
  const previous = best ? flatten(best) : []
  const expected = project.scenarios.flatMap((scene) =>
    scene.steps.map((s) => ({ scenario: scene.id, step: s.id })),
  )
  for (const group of best ? [candidate, previous] : [candidate]) {
    if (
      !group.length ||
      group.length !== expected.length ||
      group.some((f, i) => f.scenario !== expected[i].scenario || f.step !== expected[i].step)
    ) {
      throw new Error('评审帧与项目场景不完整或未对齐')
    }
  }
  const answers = await readQuestions(ask, project, output, evidence)
  if (questionsOnly) {
    evidence.issues.push(...answers)
    return
  }
  const judgments = []
  for (let i = 0; i < candidate.length; i += 8) {
    judgments.push(
      ...(await compare(ask, project, output, candidate.slice(i, i + 8), previous.slice(i, i + 8), i, scope)),
    )
  }

  // Neutral frames are allowed; a reversal, an ungrounded win or any regression vetoes promotion.
  const votes = new Set<string>()
  let recomposed = false
  let loss: string | undefined
  const issues = new Map<string, Issue>()
  for (const j of judgments) {
    const partner = judgments.find((p) => p !== j && p.offset === j.offset)
    j.votes.forEach((vote, i) => {
      const observation = j.observations[i]
      if (!loss && (observation.loss === 'both' || observation.loss === j.candidate_label)) {
        const { scenario, step } = candidate[j.offset + i]
        const detail = j.candidate_label === 'A' ? observation.a : observation.b
        loss = (scenario + ' / ' + step + ' · ' + detail).slice(0, 320)
      }
      if (
        vote === 'candidate' &&
        partner?.votes[i] === 'candidate' &&
        j.observations[i].composition === 'recomposed' &&
        partner.observations[i].composition === 'recomposed'
      )
        recomposed = true
      votes.add(partner && partner.votes[i] !== vote ? 'disagreement' : vote)
      if (vote !== 'insufficient') return
      const { scenario, step } = candidate[j.offset + i]
      issues.set(j.offset + i + ':证据', {
        scenario,
        step,
        probe: '证据',
        kind: 'visual',
        message: '当前画面无法支撑判断',
        actual: j.observations[i].criterion,
        target: '补充清晰且可对照的画面',
      })
    })
    for (const item of j.candidate_label === 'A' ? j.findings_a : j.findings_b) {
      const index = j.offset + item.frame - 1
      const { scenario, step } = candidate[index]
      issues.set(index + ':' + item.category, {
        scenario,
        step,
        probe: item.category,
        kind: 'visual',
        message: item.category + ' · ' + item.evidence,
        actual: item.evidence,
        target: item.goal,
      })
    }
  }
  evidence.issues.push(...answers, ...issues.values())
  evidence.visual = {
    ...(loss ? { loss } : {}),
    ...(scope === 'large' && best ? { recomposed } : {}),
    preference: consensus(votes),
    judgments,
    samples: candidate.map((f) => f.image),
    comparison: previous.map((f) => f.image),
    summary: judgments
      .map((j) => (best ? '候选为 ' + j.candidate_label + '：' + j.summary : j.summary))
      .join('\n'),
  }
}
