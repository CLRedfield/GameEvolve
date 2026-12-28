import { isDeepStrictEqual } from 'node:util'
import type { VisualScope } from '../skill-options.js'
import type { Capture, Probe } from '../browser/index.js'
import type { Check, Evidence, Issue, Project } from './contracts.js'
import { preservesScene, assess, unexpectedState, type Criteria } from './criteria.js'

/** A reviewer sees only ordered frame references, never the measured answers or author history. */
export function blindEvidence(data: Evidence): Evidence {
  const captures = data.captures.map(({ initial, opening, ...capture }) => ({
    ...capture,
    errors: [],
    video: null,
    frames: capture.frames.map(({ interaction, world, ...frame }) => ({ ...frame, state: {}, probes: {} })),
  }))
  return { captures, issues: [], errors: [], visual: {} }
}

export function rgb(hex: string) {
  if (!/^#[a-f\d]{6}$/i.test(hex)) throw new Error('采集到无效色值：' + hex)
  return [...Buffer.from(hex.slice(1), 'hex')]
}

export function contrast(a: string, b: string): number {
  function luminance(hex: string) {
    const [r, g, b] = rgb(hex)
      .map((c) => c / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const x = luminance(a),
    y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

export const key = (i: Issue) => JSON.stringify([i.scenario, i.step, i.probe, i.kind])

function inspect(scenario: string, step: string, probe: string, p: Probe, rule?: Check): Issue[] {
  const issues: Issue[] = []
  function issue(kind: string, message: string, actual: string, target: string, shortfall = 0) {
    issues.push({ scenario, step, probe, kind, message: probe + ' · ' + message, actual, target, shortfall })
  }
  if (!p.visible) {
    issue('hidden', '控件不可见', '隐藏', '可见')
    return issues
  }
  if (p.clipped) issue('clipped', '内容被裁切或越界', '裁切', '完整显示')
  if (p.occluded) issue('occluded', '被其他元素挡住', '遮挡', '可直接操作')
  if (rule?.contrast) {
    const ratio = contrast(p.color, p.background)
    if (ratio < rule.contrast) {
      issue(
        'contrast',
        '文字与底色对比不足',
        ratio.toFixed(2) + ':1',
        '≥ ' + rule.contrast + ':1',
        rule.contrast - ratio,
      )
    }
  }
  if (rule?.min_font && p.font_size < rule.min_font) {
    issue('font', '字号过小', p.font_size + 'px', '≥ ' + rule.min_font + 'px', rule.min_font - p.font_size)
  }
  const size = Math.min(p.width, p.height)
  if (rule?.min_target && size < rule.min_target) {
    issue(
      'size',
      '操作区过小',
      p.width + '×' + p.height,
      '短边 ≥ ' + rule.min_target + 'px',
      rule.min_target - size,
    )
  }
  return issues
}

export function evaluate(
  project: Project,
  captures: Capture[],
  baseline?: Evidence,
  criteria?: Criteria,
  permission = criteria,
  existingScenes?: number,
): Evidence {
  const issues: Issue[] = [],
    errors: string[] = []
  const checks = new Map(project.checks.map((c) => [c.probe, c]))
  const stateConflicts: NonNullable<Evidence['stateConflicts']> = []
  if (project.scenarios.length !== captures.length) errors.push('场景集合不完整')
  for (const [index, scene] of project.scenarios.entries()) {
    const capture = captures[index]
    if (scene.id !== capture?.scenario) {
      errors.push('缺少回放：' + scene.id)
      continue
    }
    errors.push(...capture.errors.map((error) => scene.id + '：' + error))
    if (scene.steps.length !== capture.frames.length) errors.push('回放未完成：' + scene.id)
    if (project.max_p95_ms && (capture.timing_ms == null || capture.timing_ms > project.max_p95_ms)) {
      errors.push(scene.id + '：帧间隔 P95 缺失或超出 ' + project.max_p95_ms + 'ms 预算')
    }
    for (const [n, step] of scene.steps.entries()) {
      const frame = capture.frames[n],
        where = scene.id + '/' + step.id
      if (step.id !== frame?.step) {
        errors.push('缺少步骤：' + where)
        continue
      }
      const initial = baseline?.captures[index]?.frames[n]
      if (initial && !preservesScene(permission, scene.id, frame, initial))
        errors.push(where + '：活动场景发生未授权变化')
      if (baseline && !initial && index < (existingScenes ?? project.scenarios.length))
        errors.push(where + '：缺少原版状态')
      if (initial) {
        // New systems can expose additional read-only fields during creation.
        // Every pre-existing field remains protected, including previous stages.
        const keys = unexpectedState(permission, scene.id, frame, initial).filter(
          (key) => existingScenes === undefined || Object.hasOwn(initial.state, key),
        )
        if (keys.length) {
          stateConflicts.push({ scenario: scene.id, step: step.id, keys })
          errors.push(where + '：只读状态与原版不一致（' + keys.join('、').slice(0, 180) + '）')
        }
      }
      // A newly introduced control may be absent in the original. Once
      // visible, subsequent versions may not lose, clip or obscure it.
      for (const name of Object.keys(step.optionalProbes ?? {})) {
        const was = initial?.probes[name]
        if (was?.visible && !was.occluded && !was.clipped) {
          const now = frame.probes[name]
          if (!now?.visible || now.occluded || now.clipped)
            errors.push(where + '：此前可见的控件不可用：' + name)
        }
      }
      for (const name of Object.keys(step.probes)) {
        const p = frame.probes[name]
        if (!Object.hasOwn(frame.probes, name)) errors.push(where + '：未采集到 ' + name)
        else {
          const rule = checks.get(name)
          const following = capture.frames[n + 1]
          const restored = following?.probes[name]
          // Do not require a passive label to pierce the modal input shield.
          // It must return unchanged immediately after a real close click.
          // Explicit checks, measurements and clickable elements stay strict.
          const shielded =
            p.behindDialog &&
            p.occluded &&
            !rule &&
            !Object.hasOwn(step.text, name) &&
            following?.input === 'click' &&
            following.interaction?.dismissedDialog &&
            scene.steps[n + 1]?.probes[name] === step.probes[name] &&
            restored?.visible &&
            !restored.occluded &&
            !restored.clipped &&
            restored.text === p.text &&
            (!initial || initial.probes[name]?.text === p.text)
          issues.push(...inspect(scene.id, step.id, name, shielded ? { ...p, occluded: false } : p, rule))
        }
      }
    }
  }
  const evidence: Evidence = { captures, errors, issues, visual: {} }
  if (stateConflicts.length) evidence.stateConflicts = stateConflicts
  if (criteria && !errors.length) assess(criteria, evidence)
  return evidence
}

export function verifyRepeat(first: Evidence, repeat: Evidence): string[] {
  // Replay of a single version must stay deterministic even for fields whose
  // baseline-to-candidate change is authorized within a numerical range.
  if (repeat.errors.length) return repeat.errors
  if (
    first.captures.length !== repeat.captures.length ||
    first.captures.some(
      (c, i) =>
        c.frames.length !== repeat.captures[i].frames.length ||
        c.frames.some((f, n) => !isDeepStrictEqual(f.state, repeat.captures[i].frames[n].state)),
    )
  )
    return ['重复回放的只读状态不一致，请先稳定输入与采样时机']
  if (
    first.captures.some((c, i) =>
      c.frames.some((f, n) => (f.world?.scene || '') !== (repeat.captures[i].frames[n].world?.scene || '')),
    )
  )
    return ['重复回放的活动场景不一致']
  // Timings may jitter; require a consistent pass/fail on both fresh plays.
  const checks = (e: Evidence) =>
    e.issues.map((i) => [key(i), ['target:p95', 'target:response_ms'].includes(i.kind) ? null : i.actual])
  const left = checks(first),
    right = checks(repeat)
  if (!isDeepStrictEqual(left, right)) {
    const n = Array.from({ length: Math.max(left.length, right.length) }, (_, i) => i).find(
      (i) => !isDeepStrictEqual(left[i], right[i]),
    )!
    const issue = first.issues[n] ?? repeat.issues[n]
    const describe = (data: Evidence) => {
      const hit = data.issues.find((i) => key(i) === key(issue))
      return hit ? '未通过（' + hit.actual.slice(0, 80) + '）' : '通过'
    }
    return [
      issue.scenario +
        '/' +
        issue.step +
        ' · ' +
        issue.probe +
        '：重复回放的检查结果不一致，首次' +
        describe(first) +
        '，再次' +
        describe(repeat) +
        '。请核对随机开局、输入时机和验收范围。',
    ]
  }
  return []
}

// Only replay checks and the blind reading answers have stable identities across
// turns. A fresh art critique is not an exhaustive inventory of previous defects.
const hard = (issue: Issue) => issue.kind !== 'visual'

export function regression(best: Evidence, candidate: Evidence): string | undefined {
  if (candidate.errors.length) return candidate.errors[0]
  const before = new Map(best.issues.filter(hard).map((i) => [key(i), i.shortfall ?? 0]))
  for (const issue of candidate.issues) {
    if (!hard(issue)) continue
    const original = before.get(key(issue))
    const where = issue.scenario + ' / ' + issue.step + ' · '
    if (original === undefined) {
      const detail = issue.kind === 'answer' ? '' : '（' + issue.actual + '，要求 ' + issue.target + '）'
      return '新增未通过的检查：' + where + issue.message + detail
    }
    if ((issue.shortfall ?? 0) > original + 1e-6)
      return (
        '未达标指标进一步恶化：' +
        where +
        issue.message +
        '（' +
        issue.actual +
        '，要求 ' +
        issue.target +
        '）'
      )
  }
}

// Compare like with like: both sides of the *same* blind comparisons. Never
// count a comment merely moving to another frame since the solo baseline as a
// regression. A mixed verdict, missing evidence and a genuine draw are distinct.
export function pairedFindings(candidate: Evidence) {
  const judgments = candidate.visual.judgments
  if (!judgments?.length) return
  const before = new Set<string>()
  const after = new Set<string>()
  const frames = candidate.captures.flatMap((c) => c.frames.map((f) => c.scenario + ' / ' + f.step))
  const votes = frames.map(() => new Map<string, string>())
  for (const j of judgments) {
    const first = j.candidate_label === 'A'
    j.votes.forEach((vote, i) => votes[j.offset + i]?.set(j.candidate_label, vote))
    for (const item of first ? j.findings_a : j.findings_b)
      after.add(j.offset + item.frame + ':' + item.category)
    for (const item of first ? j.findings_b : j.findings_a)
      before.add(j.offset + item.frame + ':' + item.category)
  }
  const neutral = votes.length > 0 && votes.every((v) => v.get('A') === 'tie' && v.get('B') === 'tie')
  const dispute = frames[votes.findIndex((v) => !v.has('A') || !v.has('B') || v.get('A') !== v.get('B'))]
  const win =
    !dispute &&
    votes.some((v) => v.get('A') === 'candidate') &&
    votes.every((v) => ['candidate', 'tie'].includes(v.get('A') ?? ''))
  const newAdvice = [...after].find((id) => !before.has(id))
  const resolved = [...before].some((id) => !after.has(id))
  return { neutral, newAdvice, resolved, dispute, win }
}

export function decide(best: Evidence, candidate: Evidence, vision = false, initialDesign?: VisualScope) {
  const redesign = initialDesign === 'large'
  const reject = (reason: string) => ({ keep: false, reason })
  const failure = regression(best, candidate)
  if (failure) return reject(failure)
  const remaining = new Set(candidate.issues.map(key))
  const fixed = best.issues.filter((i) => hard(i) && !remaining.has(key(i))).length
  const repair = '修复 ' + fixed + ' 项检查，原有通过项未退步'
  if (!vision) return fixed ? { keep: true, reason: repair } : reject('没有解决已记录的问题')

  const missing = candidate.issues.find((i) => i.kind === 'visual' && i.probe === '证据')
  if (missing) return reject('评审证据不足：' + missing.scenario + ' / ' + missing.step)
  const { preference, loss } = candidate.visual
  if (typeof loss === 'string' && loss) return reject('画面对照发现退步：' + loss)
  const paired = pairedFindings(candidate)
  if (preference !== 'candidate') {
    if (preference === 'best') return reject('双顺序画面对照更倾向保留版')
    if (preference === 'tie' && paired?.neutral && !redesign && fixed) {
      if (paired.newAdvice) {
        const [frame, category] = paired.newAdvice.split(':')
        return reject('画面对照持平，但第 ' + frame + ' 帧有待确认的' + category + '问题')
      }
      return { keep: true, reason: repair + '；双顺序逐帧均持平' }
    }
    if (paired?.dispute) return reject('交换顺序后评审意见不一致：' + paired.dispute)
    if (paired && !paired.neutral) return reject('独立画面对照有分歧，未确认新版更好')
    return reject('独立画面对照未确认新版更好')
  }
  if (redesign) {
    if (candidate.visual.recomposed !== true) return reject('双顺序评审未确认构图与信息层级实质重构')
    return { keep: true, reason: '整屏构图已重构，双顺序盲评一致更优，原有通过项未退步' }
  }
  if (fixed) return { keep: true, reason: repair + '；画面对照更优' }
  // A clean baseline is not a reason to ignore a deliberate local redesign.
  // Unlike a measurable repair, this requires a confirmed win and no new defects.
  if (initialDesign === 'balanced' && !best.issues.length && !candidate.issues.length && paired?.win)
    return { keep: true, reason: '局部设计双顺序评审更优，功能和检查项均通过' }
  const improved = paired
    ? paired.resolved || best.issues.some((i) => i.kind === 'visual')
    : best.issues.some((i) => !remaining.has(key(i)))
  if (!improved) return reject('没有解决已记录的问题')
  return { keep: true, reason: '双顺序画面对照更优，硬性检查未退步' }
}
