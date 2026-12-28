import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Frame } from '../browser/contracts.js'
import { stateAndTextChecks, type Criteria } from '../core/criteria.js'
import { privateText } from '../adapters/project.js'
import type { Evidence, Project } from '../core/contracts.js'
import { outcome, sustained } from '../core/quality.js'
import { evaluate, verifyRepeat, key } from '../core/review.js'
import { doubleCheck, type TestSite } from './suite.js'
import { inspectionSchema, type Finding } from './health.js'

function safe(text: string) {
  return privateText.test(text) ? '含疑似凭据，内容已隐藏' : text.replace(/[\u0000-\u001f]/g, ' ')
}

type Emit = (code: string, finding: Omit<Finding, 'key'>) => void

function readFrames(scene: Project['scenarios'][number], frames: Frame[], add: Emit) {
  const route = scene.id
  let playedAgain = false
  let wins = false,
    losses = false,
    terminal = false,
    resumed = false
  const flags = new Set<string>()
  for (const [i, f] of frames.entries()) {
    const { win, loss } = outcome(f)
    if (win && loss)
      add('conflict', {
        severity: 'risk',
        route,
        step: f.step,
        title: '同一步出现相反的结局信号',
        fact: '同时读到胜利和失败标记。',
        hypothesis: '可能是计分与结局使用了不同语义。',
        suggestion: '给当前玩家保留唯一的结局读口。',
      })
    if (!!win !== !!loss) {
      wins ||= !!win
      losses ||= !!loss
      if (resumed) playedAgain = true
      terminal = true
    } else if (!win && terminal && Object.keys(f.state).length) resumed = true
    if (
      i > 0 &&
      f.input &&
      Object.keys(f.state).length &&
      isDeepStrictEqual(f.state, frames[i - 1].state) &&
      f.world?.scene === frames[i - 1].world?.scene &&
      !flags.has('unchanged')
    ) {
      flags.add('unchanged')
      add('unchanged', {
        severity: 'risk',
        route,
        step: f.step,
        title: '操作前后读数相同',
        fact: '首次回放第 ' + (i + 1) + ' 步发生输入，状态读数和活动场景与上一步相同。',
        hypothesis: '输入可能无效，也可能是纯视觉反馈、刻意限制或观测字段不足。',
        suggestion: '对照录像核实反馈；若输入本应生效，补上该变化的断言。',
      })
    }
    for (const c of f.interaction?.controls ?? []) {
      if (c.dialog === 'blocked') continue
      const code = c.viewport === 'cut' ? 'cut' : c.ready && Math.min(c.width, c.height) < 36 ? 'small' : ''
      if (!code || flags.has(code)) continue
      flags.add(code)
      add(code, {
        severity: 'risk',
        route,
        step: f.step,
        title: code === 'cut' ? '有控件超出可视范围' : '有较小的点击目标',
        fact:
          '首次回放 ' +
          scene.width +
          ' × ' +
          scene.height +
          '，控件左上角 (' +
          Math.round(c.x) +
          ', ' +
          Math.round(c.y) +
          ')，尺寸 ' +
          c.width.toFixed(1) +
          ' × ' +
          c.height.toFixed(1) +
          ' CSS 像素。',
        hypothesis:
          code === 'cut'
            ? '小屏上可能需要滚动或发生裁切；也可能是有意的抽屉界面。'
            : '短边小于 36 像素是排查提示，不代表操作一定失败。',
        suggestion: '用相同视口点击中心和边缘，检查邻近控件及弹层。',
      })
    }
  }

  return { wins, losses, playedAgain }
}

function checkRoute(
  project: Project,
  index: number,
  first: Evidence,
  second: Evidence,
  seen: Set<string>,
  add: Emit,
  contract?: Criteria,
) {
  const scene = project.scenarios[index]
  const route = scene.id
  // Use the same rules as formal review, but keep each route's errors
  // separate. Matching by prefix confuses routes with similar names.
  const perRoute = (e: Evidence) => {
    const capture = e.captures[index]
    const scoped = evaluate({ ...project, scenarios: [scene] }, capture ? [capture] : [])
    scoped.issues = e.issues.filter((i) => i.scenario === route)
    return scoped
  }
  const a = perRoute(first),
    b = perRoute(second)
  const captures = [a.captures[0], b.captures[0]]
  const frames = captures[0]?.frames ?? []
  const complete = captures.every(
    (c) =>
      c?.scenario === route &&
      c.frames.length === scene.steps.length &&
      scene.steps.every((s, i) => s.id === c.frames[i]?.step),
  )
  const errors = [...new Set([...a.errors, ...b.errors])]
  for (const error of errors) {
    seen.add(error)
    const step = scene.steps.find((s) => error.startsWith(route + '：' + s.id + '：'))?.id
    add('error:' + error, {
      severity: 'failure',
      route,
      step,
      title: '回放或断言未通过',
      fact:
        (a.errors.includes(error) && b.errors.includes(error)
          ? '两次'
          : a.errors.includes(error)
            ? '首次'
            : '第二次') +
        '：' +
        error,
      hypothesis: '可能是操作条件、页面异常，或实际结果不符合原来的要求。',
      suggestion: '从同一开局复现首个失败，先核对报错和期望值，再检查后续步骤。',
    })
  }
  const drift = complete ? verifyRepeat({ ...a, errors: [] }, { ...b, errors: [] }) : []
  if (drift.length) {
    const mismatch = frames.find((f, n) => {
      const other = captures[1].frames[n]
      return !isDeepStrictEqual(f.state, other.state) || f.world?.scene !== other.world?.scene
    })
    add('drift', {
      severity: 'failure',
      title: '相同路线的两次读数不一致',
      route,
      step: mismatch?.step,
      fact: drift[0],
      hypothesis: '可能受随机事件、动画或取样时机影响。',
      suggestion: '固定开局种子，在动作结束后采样，连续复测确认。',
    })
  }
  const assertions = stateAndTextChecks(project, scene, contract)
  if (!assertions)
    add('assert', {
      severity: 'gap',
      route,
      title: '缺少状态或文字断言',
      fact: '这条路线有 ' + scene.steps.length + ' 步，没有核对状态或文字。',
      hypothesis: '能操作不代表核心玩法反馈正确。',
      suggestion: '在演示与回归里为关键动作和结束状态各补一个预期读数。',
    })

  const outcomes = readFrames(scene, frames, add)
  const stable = complete && !drift.length && isDeepStrictEqual(a.errors, b.errors)
  const p95 =
    complete && captures.every(sustained) ? Math.max(...captures.map((c) => c.timing_ms!)) : undefined
  return {
    id: safe(route),
    width: scene.width,
    height: scene.height,
    steps: scene.steps.length,
    complete,
    stable,
    passed: stable && !errors.length && !a.issues.length && !b.issues.length,
    assertions,
    ...outcomes,
    p95,
    observed: frames.filter((f) => Object.keys(f.state).length > 0).length,
  }
}

export function diagnose(
  project: Project,
  digest: string,
  first: Evidence,
  second: Evidence,
  contract?: Criteria,
) {
  const found = new Map<string, Finding>()
  function add(code: string, value: Omit<Finding, 'key'>) {
    const key = createHash('sha256')
      .update(JSON.stringify([code, value.route, value.step]))
      .digest('hex')
    if (found.has(key)) return
    found.set(key, {
      ...value,
      key,
      fact: safe(value.fact).slice(0, 600),
      route: value.route && safe(value.route),
      step: value.step && safe(value.step),
    })
  }
  const boundaries = ['两次从头回放配置路线；不判断美术品质、可玩性或真实玩家偏好。']
  if (project.questions.length || project.production?.proofs.some((p) => p.criteria.visual))
    boundaries.push('未请求模型回答画面问题，结果不能代替项目的完整评审。')
  const seen = new Set<string>()

  if (project.scenarios.some((s) => !s.seed)) boundaries.push('未配置种子的路线沿用游戏自身的随机开局。')
  const checks = project.scenarios.map((_, index) =>
    checkRoute(project, index, first, second, seen, add, contract),
  )
  const won = checks.some((r) => r.wins),
    lost = checks.some((r) => r.losses),
    playedAgain = checks.some((r) => r.playedAgain)
  const routes = checks.map(({ playedAgain, ...r }) => r)
  for (const error of [...first.errors, ...second.errors])
    if (!seen.has(error))
      add('global:' + error, {
        severity: 'failure',
        title: '整体检查未完成',
        fact: error,
        hypothesis: '可能缺少可复核的步骤或采样。',
        suggestion: '核对工程入口和完整的回放要求后复测。',
      })
  for (const i of [...first.issues, ...second.issues])
    add('issue:' + key(i), {
      severity: 'failure',
      route: i.scenario,
      step: i.step,
      title: '检查项未达标',
      fact: i.probe + '：' + i.message + '。实际 ' + i.actual + '，要求 ' + i.target + '。',
      hypothesis: '当前结果未满足既定检查，需要区分设计变化与实现问题。',
      suggestion: '保留当前验收条件，对照同一步的实机读数和要求后修正。',
    })
  if (!won || !lost)
    add('terminal', {
      severity: 'gap',
      title: '结局样本不完整',
      fact: '首轮没有识别到' + (!won && !lost ? '明确的胜负' : won ? '失败' : '胜利') + '信号。',
      hypothesis: '有的游戏没有胜负；也可能是缺少状态读口或结局路线。',
      suggestion: '有胜负条件时，分别演示成功和失败；无胜负时记录设计依据。',
    })
  if ((won || lost) && !playedAgain)
    add('second-round', {
      severity: 'gap',
      title: '重开后还能再玩完一局吗？',
      fact: '首轮回放没有在同一路线里观察到“结局 → 非结局读数 → 再次结局”。',
      hypothesis: '重开后即使面板复位，输入、计时器或资源也可能没有恢复。',
      suggestion: '连续完成两局并在第二局走不同路线，核对资源与结局。',
    })
  if (routes.some((r) => r.p95 === undefined))
    boundaries.push('部分路线没有两轮均满 60 个间隔、跨度至少 1 秒的采样，不能据此评价持续帧率。')
  if (routes.some((r) => r.observed < r.steps)) boundaries.push('有步骤未读到状态；缺失的状态不视为未变化。')
  const order = { failure: 0, risk: 1, gap: 2 }
  const findings = [...found.values()].sort((a, b) => order[a.severity] - order[b.severity])
  return inspectionSchema.parse({
    time: Date.now(),
    digest,
    routes,
    findings: findings.slice(0, 64),
    total: found.size,
    boundaries,
  })
}

export async function inspectGame(site: TestSite, project: Project, digest: string) {
  const { first, second, criteria } = await doubleCheck(site, project)
  return diagnose(project, digest, first, second, criteria)
}
