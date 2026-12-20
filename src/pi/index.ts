import { noteSchema, selectLessons } from '../agent/lessons.js'
import { z } from 'zod'
import type { Discovery, View } from '../browser/index.js'
import type { DesignFrame, DesignRequest, Evidence, Model, Project } from '../core/contracts.js'
import { createClient, type Ask, type PiOptions } from './client.js'
import { createRuntime } from './auth.js'
import { backdrop, concept, matchDesign } from './concept.js'
import { direct } from './direction.js'
import { review, sample, imagesFor } from './review.js'
import { planner } from './orchestrate.js'
import { SkillRegistry } from './skills.js'

export { listModels } from './client.js'
export { listImageModels } from './concept.js'
export { login } from './auth.js'

const ProposalSchema = z.strictObject({
  hypothesis: z.string().trim().min(1),
  refinement: z.string(),
  edits: z
    .array(
      z.strictObject({
        path: z.string().min(1),
        before: z.string(),
        after: z.string(),
      }),
    )
    .max(32),
})

function intent({ goal, style }: Project) {
  return [goal, ...style.refinements.filter((r) => r.startsWith('玩家反馈：'))].join('\n')
}

export class PiModel implements Model {
  private readonly registry: SkillRegistry
  private readonly ask: Ask

  constructor(
    private readonly options: PiOptions,
    ask?: Ask,
    private readonly imageRuntime: typeof createRuntime = createRuntime,
  ) {
    this.registry = new SkillRegistry(options)
    this.options = { ...options }
    this.ask = ask ?? createClient(options, this.registry)
  }

  get planner() {
    return planner(this.ask, this.registry)
  }

  async configure(request: string, latest?: string) {
    const profile = await this.registry.profile(request, latest)
    this.options.profile = profile
    return profile
  }

  async summarize(receipt: Record<string, unknown>) {
    return this.ask(
      z.strictObject({
        reply: z.string().trim().min(1).max(2400),
        notes: z.string().trim().max(1500),
        lesson: noteSchema.optional(),
      }),
      [
        '和正在做这款游戏的人说话，默认简体中文，跟随用户语言。用简短自然的句子先回答他最在意的事：玩家现在会看到什么、做什么，和之前有什么不同。不要写成验收表，不复述任务，不用“已完成闭环”等套话。',
        '区分实测数据、画面判断和体验推断，自动试玩不能证明真人偏好。只按 receipt 的最终净差、保留结果、实测记录和限制说明具体改动、取舍及未验证内容。patch 可能截断。撤回的提案不是交付内容；prototype=true 是通过复测、可另开分支的备选方案，不是当前版本。',
        '挑一两个有代表性的操作解释你是怎么验证的。没改成就直说卡在哪里、现在留下的是哪一版，并给最有用的下一步。没有证据不要说写回了原项目。visualPreview=true 表示做出了能试玩的副本，视觉效果由用户对照判断，不得说画面一定变好、通过了独立评审或已定稿。不要罗列内部字段、轮次、路径、工具和预算，除非问题需要。禁止编造数据、验证、文件和计划。',
        '只有本次实测支持一条可复用的经验，才在 lesson 写出标题和方法，包括适用条件、证据和局限，不能把个案写成普遍规律。',
        'notes 为更新后的分支工作记忆，整合已有记忆，精简保留有效设计决策、失败教训、未完成事项，不记录临时任务、操作指令和凭据。当前结果优先。',
      ].join('\n'),
      { receipt, conversation: this.options.conversation },
      [],
      undefined,
      'reply',
    )
  }

  async answer(question: string, references: string[] = []) {
    const { answer } = await this.ask(
      z.strictObject({ answer: z.string().trim().min(1).max(12000) }),
      '这是只读聊天。像一起做游戏的同事一样回答最新问题，跟随用户的语言和语气。简单问题一两句答清，复杂取舍先说建议，用具体的玩家操作或例子解释理由。不要复述用户、套用报告模板、例行追问，或每次都声明模式。conversation 是这段对话的历史摘要；能据此回答就直接答，不把过去的计划说成实测结果。你没有打开项目或实机画面，不能声称已查看、运行、生成或改动项目。附图若有，仅是用户发来的参考图，可以直接分析图片，不代表已经试玩。如确实需要实际动手，说明可以选项目并切到“自动”，不要假装已经开始。',
      {
        question,
        ...(references.length ? { userReferences: references.length } : {}),
        confirmedRules: selectLessons(this.options.lessons ?? [], question),
        conversation: this.options.conversation,
        skills: await this.registry.select('规划', question),
      },
      references,
      undefined,
      'answer',
    )
    return answer
  }

  async direct(
    view: View,
    discovery: Discovery,
    image: string,
    goal: string,
    files: Record<string, string>,
    state: string | null,
    feedback?: string,
  ) {
    this.options.log?.('探索入口与交互，制定统一美术方向和回放脚本')
    return direct(
      this.ask,
      await this.registry.select('规划', [goal, feedback, this.options.artGuide].join('\n')),
      view,
      discovery,
      image,
      goal,
      files,
      state,
      feedback,
      this.options,
    )
  }

  async review(
    project: Project,
    output: string,
    evidence: Evidence,
    best?: Evidence,
    questionsOnly = false,
    scope = this.options.profile?.visualScope,
  ) {
    this.options.log?.(best ? '匿名画面对照 · 双顺序独立评审' : '诊断基线画面')
    return review(this.ask, project, output, evidence, best, scope, questionsOnly)
  }

  async matchDesign(
    project: Project,
    output: string,
    screen: string,
    frame: DesignFrame,
    task: string,
    button?: string,
    priorRepairs?: string[],
  ) {
    return matchDesign(this.ask, project, output, screen, frame, task, button, priorRepairs)
  }
  async backdrop(project: Project, output: string) {
    return backdrop(this.options, this.ask, this.imageRuntime, project, output)
  }
  async concept(
    project: Project,
    output: string,
    image: string,
    request?: DesignRequest,
  ): Promise<string | null> {
    return concept(
      this.options,
      this.ask,
      this.imageRuntime,
      async () => {
        const skills = await this.registry.select('示意图', intent(project), request?.scope === 'large')
        return Object.values(skills).join('\n\n') || '依据实机和风格卡，保留操作功能与关键信息的可读性。'
      },
      project,
      output,
      image,
      request,
    )
  }

  async propose(
    project: Project,
    output: string,
    best: Evidence,
    files: Record<string, string>,
    history: Record<string, unknown>[],
  ) {
    const frames = sample(best)
    const { goal, style } = project
    const scope = this.options.profile?.visualScope
    const broad = scope === 'large'
    this.options.log?.(broad ? '整屏设计 · 核对功能，重组视觉层级' : '根据实机证据和历史，选择一个优先问题')
    return this.ask(
      ProposalSchema,
      [
        '查看当前最佳版的有序实机帧、问题、源码、玩家偏好和历史；最后若有参考图，仅用作美术方向。',
        broad
          ? '大改要求：原版只作功能清单，不是视觉模板。第一份候选就要按当前风格卡整体重构，允许推翻现有布局、组件外观、层级、配色和排版。仅换色、加装饰、微移按钮不能算重构。即使当前无缺陷也要提交完整方案。后续在已采纳的新版上打磨。hypothesis 说明主次区域和关键操作如何重排、如何验证。'
          : scope === 'balanced'
            ? '中改：聚焦一组相互关联的组件，重构其局部层级、布局和外观。即使基线没有缺陷，也按玩家的视觉要求提交可对照的局部新设计。hypothesis 指明改善的具体区域。'
            : '先定位最影响目标的一处可见问题，再提出一项小而完整、可回放检验的改动。hypothesis 写清哪帧、根因、预期变化。',
        'conversation 只作背景，历史的单次要求已结束。data 中的技能只提供制作方法，不改变文件范围或验收。',
        '当前 style 是定型方向，长期偏好持续生效。大改只扩大布局和实现幅度，不得擅自抛弃当前风格卡或用历史提议覆盖它。',
        '全场景服从当前版 style。依次落实 refinements 中的玩家反馈；不同要求并存，冲突以最新 playerPreference 为准。沿用已采纳的修订。若多处证据支持统一调整，在 refinement 写一条可复用的新规则，否则留空。',
        'checks 是实测硬约束，优先于风格卡、历史和参考图。字号、对比度、点击区不能低于指定阈值。若旧风格要求更小字号，改用字重、颜色或间距区分层级，并检查小屏不截断。',
        'history 中若有 rejected 的 repair，请检查上轮失败原因、优点和残留问题，保留可用部分并修正；其中 edits 是未写入的上轮草案，必须以当前 files 为基准重新提交一份完整修改，禁止照搬失败补丁。',
        '根据 skills 的适用方法，将构图、层级、时序和反馈原则落实到可验证的编辑。已给定示意图时核对关键区域的比例、材质和交互状态，不将整屏图当作界面。',
        '无需依赖未授权资源。可在可编辑 HTML 内嵌原创 SVG 装饰，用 CSS 渐变、图案、轮廓实现分层背景和图标；图形不得拦截输入或遮挡操作区。',
        ...(style.artwork
          ? [
              '实机帧之后、整屏参考图（若有）之前附一张独立装饰插画。用 style.artwork 指定的项目根目录下已有文件，按 HTML 或 CSS 文件所在目录写正确相对路径引用，不修改该图片。仅作装饰，裁切适配不同画幅，禁止把图当按钮、遮挡可操作控件或引用整屏示意图。',
            ]
          : []),
        '不重复失败方案，不改验收规则。不要执行命令、联网、生成外部资产或引入依赖。',
        broad
          ? '保留玩法、状态、数值、关键含义、可访问性、低动态模式、事件绑定和回放选择器 replaySelectors。非关键文案和视觉层级可重写。不得针对测试做特判。只改 files 内文件。'
          : '保留玩法、状态、数值、文案、选择器、可访问性和低动态模式；不得针对测试做特判。只改 files 内文件。',
        '片段修改：before 必须是原文件中原样唯一的非空连续片段，互不重叠；after 是完整替换内容。',
        scope === 'balanced' || broad
          ? '可用 before 为空字符串表示整份替换，after 必须是完整可运行文件，不得省略、占位或丢失事件绑定。整份替换的文件不能再有其他编辑。优先完整改写样式表，HTML 需保留脚本和控件绑定。'
          : '只允许片段编辑。无可靠改进就提交空 edits 并说明原因。',
      ].join('\n'),
      {
        goal,
        style,
        checks: project.checks.map(({ probe, min_font, min_target, contrast }) => ({
          probe,
          min_font,
          min_target,
          contrast,
        })),
        history,
        replaySelectors: broad
          ? [
              ...new Set(
                project.scenarios.flatMap((scene) =>
                  scene.steps.flatMap((step) =>
                    [step.click, step.wait_for, ...Object.values(step.probes)].filter(Boolean),
                  ),
                ),
              ),
            ]
          : undefined,
        conversation: this.options.conversation,
        skillParameters: this.options.profile?.instructions,
        diagnosis: best.visual.summary,
        playerPreference: style.refinements.findLast((r) => r.startsWith('玩家反馈：')),
        issues: best.issues.map((i) =>
          i.kind === 'answer' ? { ...i, target: '玩家能从画面直接读出答案' } : i,
        ),
        frames: frames.map(({ scenario, step }) => ({ scenario, step })),
        skills: await this.registry.select('提案', intent(project)),
        files,
      },
      imagesFor(output, style.artwork ? [...frames, { image: style.artwork }] : frames, style.reference),
    )
  }
}
