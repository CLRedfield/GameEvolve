import { dirname, join } from 'node:path'
import { z } from 'zod'
import { StepSchema, type Discovery, type View } from '../browser/index.js'
import { ProjectSchema, type Check, type Project } from '../core/contracts.js'
import type { Ask, PiOptions } from './client.js'

const text = z.string().trim().min(1)
const name = text.max(120)
const textLimits = { min_font: 14, contrast: 4.5 }
const minTarget = 36
const target = z.strictObject({
  name,
  selector: name,
  is_button: z.boolean(),
  is_solid_text: z.boolean(),
})
const action = z.strictObject({
  name,
  click: name.nullable(),
  key: name.nullable(),
  canvas_x: z.int().nonnegative().nullable(),
  canvas_y: z.int().nonnegative().nullable(),
  delay_ms: z.int().min(0).max(10_000),
  targets: z.array(target).max(12),
})
const rule = z.strictObject({
  source: text.max(20),
  scope: text.max(16),
  expected: text.max(40),
  counterexample: text.max(30),
})
const direction = z.strictObject({
  sourceState: z.enum(['coherent', 'conflict', 'placeholder']),
  concept: z.strictObject({ needed: z.boolean(), reason: text.max(200) }).optional(),
  name,
  brief: text,
  objective: z.strictObject({ step: name, subject: name, success: name }),
  rules: z.array(rule).min(3).max(6),
  alternatives: z.array(z.strictObject({ name, strengths: text, cost: text })).max(2),
  palette: z
    .array(z.strictObject({ role: name, color: z.string().regex(/^#[0-9a-fA-F]{6}$/) }))
    .min(2)
    .max(12),
  actions: z.array(action).min(2).max(8),
})

function planFor(view: View) {
  return direction.superRefine(({ actions, palette, alternatives, objective, name, rules }, ctx) => {
    const check = (valid: boolean, message: string) => {
      if (!valid) ctx.addIssue({ code: 'custom', message })
    }
    check(new Set(palette.map((c) => c.role)).size === palette.length, '色彩角色不可重复')
    if (alternatives.length) {
      const options = new Set(alternatives.map((item) => item.name))
      check(options.size === alternatives.length && options.has(name), '备选方向不得重复，且应包含选定方案。')
    }
    check(
      actions.some((a) => a.name === objective.step),
      '美术目标必须指向真实回放步骤',
    )
    check(
      rules.every((r) => r.expected !== r.counterexample),
      '期望与反例不可相同',
    )
    check(new Set(actions.map((a) => a.name)).size === actions.length, '步骤名不可重复')
    check(
      actions.some((a) => !!a.click || !!a.key || a.canvas_x !== null),
      '至少执行一次交互',
    )
    for (const [index, a] of actions.entries()) {
      const count = [a.click, a.key, a.canvas_x].filter((x) => x !== null).length
      check(index === 0 ? count === 0 : count <= 1, '第一步仅观察，其余每步最多一种输入')
      check(
        (a.canvas_x === null && a.canvas_y === null) ||
          (a.canvas_x !== null && a.canvas_y !== null && a.canvas_x < view.width && a.canvas_y < view.height),
        'Canvas 坐标需成对且位于视口内',
      )
      check(new Set(a.targets.map((t) => t.name)).size === a.targets.length, '同一步探针名不可重复')
    }
  })
}

export async function direct(
  ask: Ask,
  skills: Record<string, string>,
  view: View,
  discovery: Discovery,
  image: string,
  goal: string,
  files: Record<string, string>,
  state: string | null,
  feedback?: string,
  {
    smallScreen = true,
    artGuide,
    profile,
    conversation,
  }: Pick<PiOptions, 'smallScreen' | 'artGuide' | 'profile' | 'conversation'> = {},
): Promise<Project> {
  const { controls, canvases, title, route } = discovery
  const unity = view.path.endsWith('.unity')
  const redesign = (profile?.visualScope ?? profile?.visualDefault) === 'large'
  const plan = await ask(
    planFor(view),
    [
      '先探索当前游戏的首屏截图、交互入口和源码，再定统一美术方向和可回放场景；本阶段不改代码。',
      ...(route
        ? [
            '第一张图是首屏；第二张是完成 route 实测路径后的实机，只作美术与功能补充。宿主会额外回放这条路径，无需重复规划或猜测隐藏按钮，actions 仍从第一张首屏开始。',
          ]
        : []),
      '优先满足本次用户目标和玩家反馈 feedback；通用美术指导 artGuide 只作为上游偏好，不覆盖具体要求。再参考实机美术、题材与节奏。',
      '当前技能参数是本轮制作要求。conversation 仅作上下文，不能覆盖当前目标与最新反馈。',
      redesign
        ? '美术改版默认整屏重构，明确的局部限制和非视觉任务除外。实机只列功能与关键状态，不继承旧构图和视觉限制。按需要比较不同构图、审美和层级的方案。优先视觉品质，保留所有按钮功能、游戏状态和明确硬约束。'
        : '结合项目现状与最新指令辨别哪些视觉语言值得保留。风格改变不必改变布局，是否探索备选方向取决于不确定性。',
      '若有两个方向，逐一写辨识度、层级、状态区分与实施代价，name 必须是所选方向原名。',
      'brief 写画面依据和取舍理由。objective 只定一个关键目标：step 与 actions 的步骤名一致，subject 指画面对象和位置，success 写截图能证实或推翻的标准，避免“更好看”等空话。',
      'rules 写 3–6 条可观察约束，每条注明参考出处、适用对象、验收表现和具体反例，覆盖层级、字形、材质、动效与减弱动态；palette 给出语义色。',
      `风格卡和示意图必须满足硬性下限：纯色底文字（含副标题、说明）至少 ${textLimits.min_font}px、对比度至少 ${textLimits.contrast}:1，按钮短边至少 ${minTarget}px。不要用小于下限的字号表达次要层级。`,
      '按 skills 中适用的制作方法，将视觉层级、时序和可读性落实到规则及实机操作。以玩家目标和原游戏为准，不凭空添加其他玩法或外部资源。',
      unity
        ? 'Unity 项目，基于现有 uGUI、运行时 C# 与布局约束实现，禁止依赖 Web/CSS、第三方素材或外部工具。'
        : '只依赖 files 所允许的实现手段。可用现有可编辑 HTML 内嵌原创 SVG、CSS 图案与渐变构建设计所需的分层背景、图标与材质；明确说明如何绘制。不能要求有未见到的原画、角色贴图、字体或未授权资源才能落地。',
      '给出 concept 建议和简短依据 reason。比较现有实机、已有参考和生图的增量价值，不按任务名称预设是否需要。实际生图和看图验收由宿主后续执行，不要声称已生成。',
      '设计 2–8 个唯一命名的连续步骤。第一步仅观察，至少一次安全交互，尽可能覆盖关键反馈前后。禁止付款、提交、外联和破坏操作。',
      '若菜单有可确认的安全本地入口，不得只用 Tab 轮换焦点。优先点击进入实际模式，观察下一屏，执行一项可逆本地操作并验证反馈，能确认返回方式时再返回。只使用实机与源码有依据的入口，不猜测子页选择器，不进入联机或账号操作。',
      unity
        ? '每步仅用一个已知 uGUI 路径 click 或左上角像素坐标 canvas_x、canvas_y，禁止猜测。不要使用 key，delay_ms 指操作后等待。'
        : '每步最多一种输入：click 唯一 CSS 选择器、key 键名、Canvas 的视口像素 canvas_x 与 canvas_y；其余为 null。delay_ms 指操作后等待。',
      unity
        ? 'targets 只标注真实可见 uGUI 控件，用唯一的对象名或完整层级路径作为 selector，不是 CSS。无可验证目标时留空。'
        : 'targets 仅列该步可见且唯一的真实 DOM 元素，纯 Canvas 留空。同名探针跨步骤语义一致；纯色底文字标 is_solid_text，点击区标 is_button。',
    ].join('\n'),
    {
      goal,
      feedback,
      artGuide,
      view,
      title,
      controls,
      canvases,
      route: route?.steps,
      skills,
      files,
      conversation,
      skillParameters: profile?.instructions,
    },
    route ? [image, join(dirname(image), 'explore.png')] : [image],
  )

  const checks = new Map<string, Check>()
  const steps = plan.actions.map((a) => {
    for (const t of a.targets) {
      const rule: Check = checks.get(t.name) ?? { probe: t.name, colors: [] }
      if (t.is_solid_text) Object.assign(rule, unity ? { min_font: textLimits.min_font } : textLimits)
      if (t.is_button) rule.min_target = minTarget
      checks.set(t.name, rule)
    }
    return StepSchema.parse({
      id: a.name,
      click: a.click,
      key: a.key,
      delay_ms: a.delay_ms,
      point: a.canvas_x === null ? null : [a.canvas_x, a.canvas_y],
      probes: Object.fromEntries(a.targets.map((t) => [t.name, t.selector])),
    })
  })
  const width = Math.max(240, Math.round(view.width * 0.75))
  const height = Math.max(200, Math.round(view.height * 0.75))
  const small = {
    ...view,
    id: unity ? '小屏' : view.id === '小屏 · 低动态' ? '低动态对照' : '小屏 · 低动态',
    state,
    width,
    height,
    reduced_motion: !unity,
    steps: steps.map((step) => ({
      ...step,
      point: step.point && [
        Math.floor((step.point[0] * width) / view.width),
        Math.floor((step.point[1] * height) / view.height),
      ],
    })),
  }
  return ProjectSchema.parse({
    name: title.trim().slice(0, 120) || 'Web',
    goal,
    editable: Object.keys(files),
    style: {
      version: 1,
      concept: plan.concept,
      name: plan.name,
      brief:
        plan.brief +
        ' 核验「' +
        plan.objective.step +
        '」中的' +
        plan.objective.subject +
        '：' +
        plan.objective.success,
      rules: plan.rules.map((r) => `[${r.source}] ${r.scope}：${r.expected}；反例：${r.counterexample}`),
      alternatives: plan.alternatives.map((a) => `${a.name}：${a.strengths}；代价：${a.cost}`),
      palette: Object.fromEntries(plan.palette.map((c) => [c.role, c.color])),
    },
    scenarios: [{ ...view, state, steps }, ...(smallScreen ? [small] : [])],
    checks: [...checks.values()],
  })
}
