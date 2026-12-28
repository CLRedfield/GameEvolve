import { recipeId } from './recipe.js'
import { routeScene } from '../adapters/explore.js'
import { playModeFor } from '../agent/play-policy.js'
import { runAgent } from '../agent/runtime.js'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { adapter } from '../adapters/index.js'
import { ViewSchema, type Discovery, type View } from '../browser/index.js'
import {
  OptionsSchema,
  ProjectSchema,
  type Dependencies,
  type Options,
  type Project,
  type Status,
} from './contracts.js'
import { save, Session } from './session.js'
import { applyGuidance, ArtDirector } from './art.js'
import { copyReference, optionalEntry, restoreArtwork, Workspace } from './workspace.js'

export * from './contracts.js'

function starter(view: View, discovery: Discovery, files: string[], opts: Options): Project {
  const probes = Object.fromEntries(
    discovery.controls
      .slice(0, 12)
      .map((item, n) => [n + 1 + ' · ' + item.label.slice(0, 80), item.selector]),
  )
  return ProjectSchema.parse({
    name: discovery.title.trim().slice(0, 120) || 'Web',
    goal: '检查首屏操作区域与遮挡',
    style: {
      version: 1,
      name: '沿用既有画面',
      brief: '保留原有构图、信息层级与识别色。',
      rules: ['不遮挡操作入口', '保留关键状态和数字'],
    },
    editable: files,
    scenarios: [{ ...view, state: opts.state, steps: [{ id: '首屏', probes }] }],
    patience: opts.patience,
    max_p95_ms: opts.maxP95Ms,
    max_rounds: opts.rounds,
    checks: Object.keys(probes).map((probe) => ({ probe, min_target: 36 })),
  })
}

function focusOnly(project: Project) {
  return project.scenarios.every((s) =>
    s.steps.every((step) => !step.click && !step.point && (!step.key || /^(Shift\+)?Tab$/i.test(step.key))),
  )
}

function includeRoute(recipe: Project, discovery: Discovery, view: View) {
  const path = discovery.route?.steps
  if (!path?.length || recipe.scenarios.length >= 20) return
  // Different paths may share a landing-page button. Compare the full
  // sequence so a new flow can be added without replaying duplicate paths.
  const alreadyCovered = recipe.scenarios.some((s) => {
    if (s.path !== view.path) return false
    const clicks = s.steps.filter((step) => step.click)
    return path.every((item, i) => clicks[i]?.click === item.selector)
  })
  if (alreadyCovered) return
  let id = '本地试玩'
  for (let i = 2; recipe.scenarios.some((s) => s.id === id); i++) id = '本地试玩 ' + i
  recipe.scenarios.push(routeScene(view, id, path))
}

function preference(notes: string | undefined, feedback?: string) {
  if (!feedback) return notes ?? ''
  const durable = /(?:以后|长期|始终|一直|请记住|全局偏好|我喜欢|我不喜欢|我偏好|今后|所有界面|永远)/
  const temporary = /(?:本次|这次|这一次|这轮|本轮|暂时|临时|不要记住|不用记住|别记住)/
  const parts = feedback
    .split(/[。；;\n]|[，,](?=(?:本次|这次|这一次|这轮|本轮|暂时|临时|请记住|以后|今后))/)
    .filter((s) => durable.test(s) && !temporary.test(s))
  if (!parts.length) return notes ?? ''
  return [...new Set([...(notes ?? '').split('\n'), ...parts].map((s) => s.trim()).filter(Boolean))]
    .join('\n')
    .slice(-2000)
}

async function settings(opts: Options) {
  if (opts.mode === 'init' && opts.config) throw new Error('初始化不读取已有配置')
  if (opts.mode === 'local' && opts.goal) throw new Error('本地检查不解释自然语言目标，请切换到自动模式。')
  if (opts.mode === 'local' && !opts.config) opts.rounds = 0
  if (opts.config) {
    if (opts.entry || opts.edit || opts.width || opts.height || opts.state) {
      throw new Error('使用配置时请在项目文件中设置场景及可编辑路径')
    }
    const text = await readFile(opts.config, 'utf8')
    const project = ProjectSchema.parse(JSON.parse(text.replace(/^\uFEFF/, '')))
    if (opts.mode === 'local' && project.questions.length) throw new Error('配置中的看图问答需要 Pi')
    return project
  }
  if (opts.mode === 'pi' && !opts.goal) throw new Error('请指定改进目标或项目配置')
}

export async function execute(options: Options, deps: Dependencies): Promise<Status> {
  const opts = OptionsSchema.parse(options)
  if (!opts.site && !opts.create) throw Error('请先选择游戏项目。')
  if (
    opts.create &&
    (opts.mode !== 'pi' || !deps.planner || opts.rounds === 0 || deps.policy?.writeMode === 'direct')
  )
    throw Error('创造模式需要 Pi 规划器、独立副本和非零制作轮数。')
  const deadline = performance.now() + (opts.budgetMinutes ?? Infinity) * 60_000
  deps.signal?.throwIfAborted()
  const model = opts.mode === 'pi' ? deps.model : undefined
  if (opts.mode === 'pi' && !model) throw new Error('Pi 尚未配置')
  const video = opts.mode !== 'init' && (opts.video ?? true)
  let recipe = await settings(opts)
  // A local branch label is not player feedback or a new style instruction.
  if (
    deps.artworkInput &&
    (!recipe ||
      opts.mode !== 'local' ||
      deps.revision ||
      deps.regression ||
      !deps.expectedInput ||
      !deps.freezeSite)
  )
    throw Error('换图只能作为已核对的本地分支输入。')
  const expectedRecipe = deps.expectedWebRecipe ?? deps.artworkInput?.recipe
  if (expectedRecipe && (!recipe || expectedRecipe !== recipeId(recipe)))
    throw Error('项目配置已改变，请重新核对输入。')
  if (deps.revision || deps.regression || deps.artworkInput) opts.feedback = undefined
  if (deps.revision) {
    if (!recipe || opts.mode !== 'local' || deps.regression) throw Error('需求变更只能从独立的本地分支开始。')
    const { reviseProject } = await import('../studio/revision.js')
    const { project, record } = reviseProject(deps.revision.source, recipe, deps.revision.input)
    if (record.fingerprint !== deps.revision.fingerprint) throw Error('原配置已经改变，请重新核对变更内容。')
    recipe = project
  }
  if (deps.regression) {
    if (!recipe || opts.mode !== 'local') throw Error('只有本地复测可以加入演示路线。')
    recipe = ProjectSchema.parse({ ...recipe, scenarios: [...recipe.scenarios, deps.regression] })
  }
  const seed = deps.frozen && recipe ? structuredClone(recipe) : undefined
  const previousGoal = recipe?.goal
  const versioned = !!(deps.planner || deps.frozen || opts.design || recipe?.notebook)
  const requestText = [opts.goal !== previousGoal ? opts.goal : '', opts.feedback].filter(Boolean).join('\n')
  const lock = opts.design === 'keep' || (!opts.design && !!recipe?.notebook?.locked)
  const reset = !!model && (opts.rounds ?? recipe?.max_rounds ?? 1) > 0 && opts.design === 'reset'
  const notes = preference(opts.preferences ?? recipe?.notebook?.preferences, opts.feedback ?? opts.goal)
  const inherit = !!(recipe && versioned && !reset)
  if (inherit && model && !deps.planner)
    deps.log('沿用风格卡 v' + (recipe!.style.version ?? 1) + ' · ' + recipe!.style.name + '，跳过总设计')
  const initialMessages: string[] = []
  const profile = await model?.configure?.(
    [opts.goal ?? previousGoal, opts.feedback].filter(Boolean).join('\n'),
    recipe && versioned ? requestText : opts.feedback || undefined,
  )
  const scope = profile?.visualScope
  const redesign = scope === 'large'
  if (
    opts.entryGrant &&
    (redesign || profile?.visualDefault === 'large') &&
    recipe &&
    (opts.rounds ?? recipe.max_rounds) > 0
  ) {
    if (optionalEntry(recipe) !== opts.entryGrant) throw Error('入口或可编辑范围已发生变化，请重新核对配置。')
    recipe.editable.push(opts.entryGrant)
    deps.log('本次授权 · 新版本可编辑入口 ' + opts.entryGrant)
  }
  const ws = await Workspace.create(
    opts.site,
    opts.output,
    recipe?.editable ?? opts.edit,
    opts.entry,
    deps.signal,
    scope,
    deps.planner && (opts.access === 'auto' || (opts.create && !recipe && !opts.access)) && !opts.edit
      ? recipe
        ? deps.inheritAccess
          ? 'inherited'
          : 'fixed'
        : 'automatic'
      : 'fixed',
    !!opts.create && !recipe,
  )
  if (expectedRecipe && ws.info.engine !== 'web') throw Error('该分支操作只能用于 Web 游戏。')
  if (ws.info.engine === 'unity') {
    if (opts.maxP95Ms || recipe?.max_p95_ms)
      throw Error('Unity PlayMode 未采集帧间隔，请移除 Web 专用的 P95 验收条件。')
    if (recipe?.checks.some((c) => c.contrast)) throw Error('Unity 不支持 DOM 对比度检查')
    if (!recipe) opts.entry = ws.info.entry
    deps.log('Unity ' + ws.info.version + ' · ' + ws.info.entry)
  }
  deps.log('输出：' + ws.output)
  const browser = adapter(
    ws,
    opts,
    video,
    deps.signal,
    !!deps.planner || redesign || scope === 'balanced',
    deps.log,
  )
  try {
    if (opts.mode !== 'init') {
      deps.log('建立隔离快照，原始站点保持只读')
      await ws.snapshot(deps.artworkInput)
    }
    if (deps.frozen) {
      const frozen = await ws.freeze(!!deps.freezeSite, opts.config, seed)
      if (deps.expectedInput && ws.digest !== deps.expectedInput)
        throw Error('保存的输入版本已变化，无法精确重跑。')
      if (deps.expectedSeed && frozen?.digest !== deps.expectedSeed)
        throw Error('原配置或设计参考已变化，无法精确重跑。')
      if (frozen && recipe) {
        opts.config = join(ws.output, 'seed', 'project.json')
        recipe.style.reference = frozen.project.style.reference
      }
      deps.frozen({ site: !!deps.freezeSite, config: !!opts.config, digest: ws.digest, seed: frozen?.digest })
    }
    if (recipe && versioned) {
      recipe.style.refinements = recipe.style.refinements.filter(
        (value) => !value.startsWith('玩家反馈：') && !value.startsWith('长期偏好：'),
      )
    }
    if (model && deps.planner) {
      return await runAgent({
        opts,
        deps: { ...deps, profile, model, planner: deps.planner },
        ws,
        browser,
        recipe,
        lock,
        notes,
        video,
        deadline,
      })
    }
    const files = opts.mode === 'init' ? {} : await ws.read(model ? 180_000 : Infinity)
    // An old focus-only menu can gain a verified path, never lose a check.
    const replan = !!(
      model &&
      recipe &&
      (versioned ? reset : redesign) &&
      (opts.rounds ?? recipe.max_rounds) > 0
    )
    let hasStart = false
    const broaden = recipe && scope === 'balanced' && (opts.rounds ?? recipe.max_rounds) > 0
    const canExplore =
      model &&
      ['light', 'deep'].includes(playModeFor(opts.playMode, opts.feedback ?? opts.goal)) &&
      (!recipe ||
        ((replan || broaden || redesign) && focusOnly(recipe) && (!recipe.notebook?.scouted || replan))) &&
      !/仅(?:看|检查|评审|观察)首屏|只(?:看|检查|评审|观察)首屏|不要(?:点击|进入|试玩)|禁止(?:点击|进入|试玩)/.test(
        [opts.goal ?? recipe?.goal, opts.feedback].join('\n'),
      )
    if (!recipe || replan) {
      const { steps, state, ...view } = recipe?.scenarios[0] ?? {
        ...ViewSchema.parse({
          id: '主视口',
          path: opts.entry,
          width: opts.width ?? 1280,
          height: opts.height ?? 720,
          reduced_motion: opts.reducedMotion,
          muted: opts.muted,
        }),
        steps: [],
        state: opts.state ?? null,
      }
      deps.log(replan ? '整屏重构 · 从当前实机重新设计，沿用功能回放与检查项' : '发现可见控件和画布')
      const discovery = await browser.inspect(
        opts.mode === 'init' ? (deps.freezeSite ? join(ws.output, 'input') : ws.source) : ws.root,
        view,
        ws.output,
      )
      if (canExplore && !discovery.errors.length) {
        deps.log('探索本地玩法入口，核实点击后的实际画面')
        await browser.explore(ws.root, view, ws.output, discovery)
        if (discovery.route) deps.log('实测路径 · ' + discovery.route.steps.map((s) => s.label).join(' → '))
      }
      await save(join(ws.output, 'discovery.json'), discovery)
      if (discovery.errors.length || discovery.image !== 'start.png')
        throw new Error(discovery.errors[0] ?? '无法采集首屏')
      hasStart = true
      if (opts.mode === 'init') {
        const draft = starter(view, discovery, ws.editable, opts)
        await save(join(ws.output, 'project.json'), draft)
        deps.log('已生成首屏配置草案：' + join(ws.output, 'project.json'))
        return 'passed'
      }
      if (!model) {
        recipe = starter(view, discovery, ws.editable, opts)
        deps.log('已识别首屏，正在本地检查操作区域和遮挡。')
      } else {
        deps.signal?.throwIfAborted()
        deps.log('Pi 制定美术方向与回放计划，可编辑文件：' + ws.editable.join('、'))
        initialMessages.push(...(deps.steer?.('规划') ?? []))
        const plan = await model!.direct(
          view,
          discovery,
          join(ws.output, discovery.image),
          opts.goal ?? recipe!.goal,
          files,
          state,
          [opts.feedback, notes && '长期偏好：' + notes, ...initialMessages].filter(Boolean).join('\n') ||
            undefined,
        )
        // Never grant additional file access, a filesystem reference or a change
        // to existing gameplay assertions from model output.
        recipe = recipe
          ? ProjectSchema.parse({
              ...recipe,
              style: {
                ...plan.style,
                version: (recipe.style.version ?? 1) + 1,
                reference: null,
                artwork: undefined,
                artworkKind: undefined,
              },
            })
          : ProjectSchema.parse({
              ...plan,
              editable: ws.editable,
              goal: opts.goal,
              patience: opts.patience ?? plan.patience,
              max_p95_ms: opts.maxP95Ms ?? plan.max_p95_ms,
              style: { ...plan.style, reference: null, artwork: undefined, artworkKind: undefined },
            })
        if (replan && opts.feedback) recipe.goal = opts.feedback
        if (canExplore) includeRoute(recipe, discovery, view)
      }
    } else {
      if (canExplore) {
        const { steps, state, ...view } = recipe.scenarios[0]
        const discovery = await browser.inspect(ws.root, view, ws.output)
        if (!discovery.errors.length) {
          hasStart = discovery.image === 'start.png'
          deps.log('探索本地玩法入口，保留原有回放和检查项')
          await browser.explore(ws.root, view, ws.output, discovery)
          await save(join(ws.output, 'discovery.json'), discovery)
          includeRoute(recipe, discovery, view)
        }
      }
      if (recipe.style.reference)
        recipe.style.reference = await copyReference(opts.config!, recipe.style.reference, ws.output)
    }
    if ((model || versioned) && recipe.style.artwork && opts.config) {
      recipe.style.artwork = await restoreArtwork(ws, dirname(opts.config), recipe.style.artwork)
      if (!recipe.style.artwork) deps.log('独立插画 · 未找到配套文件，不再作为新素材传入')
    }
    if (versioned) {
      recipe.notebook = {
        preferences: notes,
        locked: lock,
        scouted: !!canExplore || recipe.notebook?.scouted,
      }
      if (notes) recipe.style.refinements.push('长期偏好：' + notes)
    }
    if (opts.goal) recipe.goal = opts.goal
    if (opts.rounds !== undefined) recipe.max_rounds = opts.rounds
    if (opts.stopAfter !== undefined) recipe.patience = opts.stopAfter
    const steps = recipe.scenarios.flatMap((s) => s.steps)
    deps.log(
      '回放计划 · ' +
        recipe.scenarios.length +
        ' 个场景 · ' +
        steps.length +
        ' 步 · ' +
        (focusOnly(recipe)
          ? '仅观察或切换焦点，未覆盖实际点击'
          : steps.filter((s) => s.click || s.point).length + ' 次点击'),
    )
    deps.log('可编辑范围 · ' + (ws.editable.join('、') || '无可编辑文件'))
    deps.log('迭代上限 · ' + recipe.max_rounds + ' 轮 · 连续 ' + recipe.patience + ' 轮未通过会提前停止')
    recipe.style.version ??= 1
    if (opts.feedback) {
      const preference = '玩家反馈：' + opts.feedback
      const previous = recipe.style.refinements.findLast((value) => value.startsWith('玩家反馈：'))
      if (previous !== preference) recipe.style.refinements.push(preference)
    }
    deps.signal?.throwIfAborted()
    const session: Dependencies = {
      ...deps,
      model,
      profile,
      localScan: opts.mode === 'local' && !opts.config,
    }
    const art = new ArtDirector(session, ws, browser, !!opts.config, () => hasStart)
    if (model) {
      initialMessages.push(...(deps.steer?.('美术方向') ?? []))
      applyGuidance(recipe, initialMessages)
      const sameDirection = previousGoal === recipe.goal && (recipe.style.reference || !!opts.feedback)
      const request = [
        sameDirection || (inherit && !requestText) ? '' : recipe.goal,
        opts.feedback,
        ...initialMessages,
      ]
        .filter(Boolean)
        .join('\n')
      await art.prepare(recipe, request)
    }
    return await new Session(recipe, ws, files, browser, session, deadline, video, art).run()
  } finally {
    await browser.close()
  }
}
