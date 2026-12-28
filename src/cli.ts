#!/usr/bin/env node
import './storage/cli-bootstrap.js'
import { deliveryPlan, transfer, deliverySchema } from './storage/delivery.js'
import { policies } from './storage/policy.js'
import { acquire } from './storage/runtime.js'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { requireOutput, storage, plainPath } from './storage/layout.js'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { Controller } from './agent/control.js'
import { outputFor, run, TaskSchema } from './engine.js'
import { loginProviders, antigravity } from './model-controls.js'

const help = `GameEvolve · TypeScript + Pi
  gameevolve login [openai-codex|openai]       在浏览器中授权 Pi
  gameevolve login antigravity                 通过 Google 官方 agy 连接或刷新 Gemini 套餐模型
  gameevolve logout antigravity                仅断开 GameEvolve，不退出 Google 账号
  gameevolve models                            显示可用模型
  gameevolve skills                            查看内置与本地可选技能
  gameevolve restore <原游戏目录> -o <写回时的任务目录>
  --calls 最大模型调用次数，--write-back 通过验收后写回改动及配套原画（默认不写回）
  -o 限制在当前资料库的 Runs 目录下；--strategy direct 仅控制协作，并非写入授权。
  gameevolve init <游戏目录> [-o 新目录]             本地发现控件并创建配置草案
  gameevolve run <游戏目录> -g "目标"               按目标自主调查、追问或试改
  gameevolve create -g "游戏构想"                  从空白 Web 开始，策划、制作、试玩并验收
  gameevolve create [工程目录] -g "游戏构想"         从 Web 或启用场景的 Unity 工程副本开始
  gameevolve create <上次输出/play> -c <上次输出/project.json>  继续未完成的制作计划
  gameevolve run <游戏目录> -c project.json         复用配置、偏好与历史
  --strategy auto|direct|grill|plan  [无交互终端默认 direct]
  --play auto|off|light|deep  [自主决定 / 关闭额外试玩 / 轻量 / 深入，均为上限]
  --agent pi|local   --provider 提供方   --model 模型   --timeout 无响应秒数（默认 180）
  --thinking auto|off|minimal|low|medium|high|xhigh|max   自动按模型能力优先中档
  --concept auto|always|off 默认自动判断，自动选用仅限当前 OpenAI 订阅
  --visual-review blind|preview   双盲评审（CLI 默认）或交付实机副本，不可用 preview 自动写回
  --image-provider 生图提供方 --image-model 生图模型（指定 API 可能单独计费）
  --skill 本地技能名（显式允许，可重复）
  --skill-option 技能名.参数=值（可重复，例如 mini-game-design.scope=large）
  --rounds 0..20 (0 只审查)   --budget 分钟  --feedback 玩家偏好  --no-video
  --browser chrome|msedge|chromium    --width 1280   --height 720
  --entry index.html|Assets/Scenes/Main.unity   --state @auto|@dom|readGame|ReadState   --edit 路径(可重复)
  -g/--goal  -c/--config  -o/--out   -h/--help
支持离线 Web 和 Unity 工程。Pi 默认按需调查源码并发送相关内容及实机画面；--edit 或配置限制范围。\nUnity CLI 会在本机运行副本的项目脚本和候选 C#，仅使用可信工程。local 不使用模型，不指定配置时只检查首屏。`

async function main() {
  const {
    values: v,
    positionals: [cmd, site, ...extra],
  } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      out: { type: 'string', short: 'o' },
      goal: { type: 'string', short: 'g' },
      config: { type: 'string', short: 'c' },
      agent: { type: 'string' },
      calls: { type: 'string' },
      'write-back': { type: 'boolean' },
      strategy: { type: 'string' },
      play: { type: 'string' },
      provider: { type: 'string' },
      model: { type: 'string' },
      thinking: { type: 'string' },
      'visual-review': { type: 'string' },
      'image-provider': { type: 'string' },
      'image-model': { type: 'string' },
      concept: { type: 'string' },
      skill: { type: 'string', multiple: true },
      'skill-option': { type: 'string', multiple: true },
      timeout: { type: 'string' },
      rounds: { type: 'string' },
      budget: { type: 'string' },
      feedback: { type: 'string' },
      browser: { type: 'string' },
      'no-video': { type: 'boolean' },
      width: { type: 'string' },
      height: { type: 'string' },
      entry: { type: 'string' },
      state: { type: 'string' },
      edit: { type: 'string', multiple: true },
    },
  })
  if (!cmd || v.help) {
    console.log(help)
    return
  }
  const ctrl = new AbortController()
  process.on('SIGINT', () => ctrl.abort(new Error('已停止')))
  if (cmd === 'skills') {
    const { listSkills } = await import('./pi/skills.js')
    console.table(
      (await listSkills(resolve(import.meta.dirname, '../../skills'))).map(
        ({ name, source, description, parameters }) => ({
          name,
          source,
          description: description.slice(0, 48),
          options:
            parameters?.map((p) => p.key + '=' + p.choices.map((c) => c.value).join('|')).join(' ') ?? '',
        }),
      ),
    )
    return
  }
  if (cmd === 'models') {
    const models = await (await import('./pi/index.js')).listModels()
    if (!models.length) console.log('没有可用模型，先运行 gameevolve login')
    else console.table(models.map(({ levels, ...model }) => ({ ...model, thinking: levels.join(' / ') })))
    const images = await (await import('./pi/index.js')).listImageModels()
    if (images.length) {
      console.log('可选生图通道（工具权限须以实际调用为准）：')
      console.table(images)
    }
    return
  }
  if (cmd === 'logout' && site === antigravity && !extra.length) {
    await (await import('./pi/accounts.js')).logout(antigravity)
    console.log('已断开 GameEvolve 的 Antigravity 连接，未退出 Google 账号。')
    return
  }
  if (cmd === 'login') {
    const provider = loginProviders.find((id) => id === (site ?? 'openai-codex'))
    if (!provider) throw new Error('未知登录方式')
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      const { login } = await import('./pi/auth.js')
      await login(provider, {
        signal: ctrl.signal,
        notify: (msg, url) => console.log(msg, url ?? ''),
        prompt: (label) => rl.question(label + ' ', { signal: ctrl.signal }),
      })
      console.log(
        provider === antigravity
          ? '已连接。运行 models 查看 Gemini 模型，用 --provider antigravity --model 指定。'
          : 'Pi 已完成授权',
      )
    } finally {
      rl.close()
    }
    return
  }
  if (cmd === 'restore' && site && v.out && !extra.length) {
    const output = resolve(v.out)
    requireOutput(output)
    const record = JSON.parse(await readFile(plainPath(join(output, 'delivery.json')), 'utf8'))
    if (record.origin !== resolve(site)) throw Error('恢复目标不匹配。')
    const plan = deliverySchema.parse(record)
    const release = await acquire(storage!.root)
    try {
      await transfer(storage!, resolve(site), output, plan, true, () => {})
    } finally {
      await release()
    }
    console.log('已恢复原文件')
    return
  }
  if (
    (!site && cmd !== 'create') ||
    extra.length ||
    !['run', 'init', 'create'].includes(cmd) ||
    (v.agent && !['local', 'pi'].includes(v.agent))
  )
    throw new Error(help)
  const number = (s?: string) => (s === undefined ? undefined : Number(s))
  const selections = new Map<string, Record<string, string>>()
  for (const raw of v['skill-option'] ?? []) {
    const matched = raw.match(/^([\w-]+)\.([\w-]+)=([\w-]+)$/)
    if (!matched) throw Error('技能参数格式应为：技能名.参数=值')
    const [, name, key, value] = matched
    selections.set(name, { ...selections.get(name), [key]: value })
  }
  if (v['visual-review'] === 'preview' && (v['write-back'] || number(v.rounds) === 0))
    throw Error('实机预览只交付可复测的修改副本。自动写回或仅评审时请改用 --visual-review blind。')
  if (cmd === 'create' && v['write-back']) throw Error('创造模式只生成独立副本，请在输出目录查看 play。')
  const task = TaskSchema.parse({
    create: cmd === 'create' || undefined,
    site: site ? resolve(site) : '',
    mode: cmd === 'init' ? 'init' : (v.agent ?? 'pi'),
    goal: v.goal,
    playMode: v.play,
    strategy: v.strategy ?? (process.stdin.isTTY ? 'auto' : 'direct'),
    config: v.config ? resolve(v.config) : undefined,
    edit: v.edit,
    access: v.edit || v.config ? undefined : 'auto',
    state: v.state,
    entry: v.entry,
    width: number(v.width),
    height: number(v.height),
    browser: v.browser,
    video: !v['no-video'],
    rounds: number(v.rounds),
    budgetMinutes: number(v.budget),
    feedback: v.feedback,
    provider: v.provider,
    model: v.model,
    thinking: v.thinking,
    visualReview: v['visual-review'],
    timeout: number(v.timeout),
    imageProvider: v['image-provider'],
    imageModel: v['image-model'],
    imageMode: v.concept,
    extraSkills: v.skill,
    skillOptions: Object.fromEntries(selections),
  })
  const output = v.out ? resolve(v.out) : outputFor(task.site)
  requireOutput(output)
  let outcome = ''
  let asked = ''
  const controller = new Controller(ctrl.signal, (state) => {
    const question = state.question
    if (!question || asked === question.id) return
    asked = question.id
    if (!process.stdin.isTTY) {
      ctrl.abort(Error('当前没有交互终端，请使用 --strategy direct。'))
      return
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    rl.on('SIGINT', () => ctrl.abort(Error('已停止')))
    console.log(question.prompt, question.reason)
    question.options.forEach((option, i) =>
      console.log(i + 1, option, i === question.recommended ? '（推荐）' : ''),
    )
    void rl
      .question('选择序号或直接回答：', { signal: ctrl.signal })
      .then((reply) => {
        const text = question.options[Number(reply) - 1] ?? reply
        controller.command({ kind: 'answer', id: question.id, text: text.trim() || '交给 Agent 决定' })
      })
      .catch((e) => ctrl.abort(e))
      .finally(() => rl.close())
  })
  let verified = false
  const result = await run(task, output, resolve(import.meta.dirname, '../..'), ctrl.signal, console.log, {
    controller,
    policy: policies.parse({ maxCalls: number(v.calls), writeMode: v['write-back'] ? 'direct' : 'isolate' }),
    checkpoint: (ok) => {
      verified = ok
    },
    sealed: async ({ before, after }, status) => {
      if (!v['write-back'] || status !== 'passed' || !verified) return
      const plan = deliveryPlan(before, after)
      if (plan.blocked) throw Error(plan.blocked)
      if (!plan.files.length) return
      await transfer(storage!, task.site, output, plan, false, () => {}, ctrl.signal)
      console.log('已写回原工程，可用 restore 加原目录与 -o 本次输出目录撤销。')
    },
    outcome: (reply) => {
      outcome = reply
    },
  })
  if (outcome) console.log(outcome)
  const production = controller.current.production
  if (production) {
    const done = new Set(production.proofs.map((s) => s.stage))
    console.log(production.design.title + ' · 策划与进度：' + join(output, 'project.json'))
    for (const stage of production.design.stages)
      console.log((done.has(stage.id) ? '已验收 · ' : '待制作 · ') + stage.title)
  }
  console.log(result)
  process.exitCode = result === 'passed' ? 0 : result === 'partial' ? 2 : 1
}
main().catch((error) => {
  console.error(error.message)
  process.exitCode = process.exitCode || 1
})
