import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, realpath, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai'
import type { Channel } from '../src/browser/index.js'
import { execute } from '../src/core/index.js'
import { Controller } from '../src/agent/control.js'
import { resolveMethod } from '../src/agent/method.js'
import {
  activate,
  combineCriteria,
  emptyBoard,
  readyNodes,
  revise,
  settle,
  agendaSchema,
} from '../src/agent/objectives.js'
import { winner } from '../src/core/competition.js'
import { responseTime, timeline } from '../src/core/timeline.js'
import { analyze } from '../src/agent/analysis.js'
import { Drafts } from '../src/agent/drafts.js'
import { editorView, exactEdits } from '../src/agent/editing.js'
import { PiModel } from '../src/pi/index.js'
import { framePath, summary, buttonFrames } from '../src/report/results.js'
import { archiveDigest, pendingReview, repairDraft } from '../src/desktop/fork.js'
import type { Job } from '../src/desktop/shared.js'
import { submit, type Ask } from '../src/pi/client.js'
import { Workspace } from '../src/core/workspace.js'
import { identify } from '../src/adapters/project.js'
import { Playtester } from '../src/agent/playtest.js'
import { allowance, playModeFor, usage } from '../src/agent/play-policy.js'
import { toolsFor, strategyFor } from '../src/agent/actions.js'
import { Investigator } from '../src/agent/evidence.js'
import { ScenarioSchema } from '../src/browser/contracts.js'
import { ProjectSchema } from '../src/core/contracts.js'
import { Browser } from '../src/browser/browser.js'
import type { Trail } from '../src/agent/contracts.js'

async function game(t: TestContext) {
  const root = join(await realpath(tmpdir()), 'codex-' + randomUUID())
  const site = join(root, 'game'),
    output = join(root, 'run')
  await mkdir(site, { recursive: true })
  t.after(async () => {
    assert.equal(await realpath(root), root)
    await rm(root, { recursive: true, maxRetries: 4 })
  })
  await writeFile(
    join(site, 'index.html'),
    '<button id="go">go</button><script type="module" src="./main.ts"></script>',
  )
  await writeFile(
    join(site, 'main.ts'),
    "import {increment} from './config.js'; let distance:number=0; window.readState=()=>({distance,level:1}); document.querySelector('#go')!.addEventListener('click',()=>distance+=increment)",
  )
  await writeFile(join(site, 'config.ts'), 'export const increment:number=10')
  return {
    site,
    output,
    video: false,
    edit: ['main.ts', 'config.ts'],
    mode: 'pi' as const,
    browser: process.env.GAMEEVOLVE_BROWSER as Channel,
    rounds: 2,
  }
}
test(
  '美术默认大改：先用指定的实机步骤出稿，按钮未还原则返修，回放与设计稿同帧',
  { timeout: 90000 },
  async (t) => {
    const input = await game(t)
    const goal = '重新设计选项界面'
    const designFrame = { scenario: '选项', step: '打开' }
    await writeFile(
      join(input.site, 'index.html'),
      '<link rel="stylesheet" href="game.css"><button id="go" onclick="document.body.className=\'open\'">选项</button>',
    )
    await writeFile(
      join(input.site, 'game.css'),
      'button{width:145px;height:58px}.open button{margin-left:0}button:focus-visible{outline:4px solid blue}button:hover{background:orange}button:active{background:black}',
    )
    let planned = false,
      concepts = 0,
      attempts = 0,
      reviews = 0
    const ask: Ask = async (schema, _, data, images) => {
      const d = data as Record<string, any>
      if (!planned) {
        planned = true
        return schema.parse({
          reason: goal,
          actions: [
            {
              tool: 'experiment',
              title: goal,
              brief: goal,
              files: ['game.css'],
              reuse: [],
              designFrame,
              scenes: [{ id: '选项', steps: [{ id: '打开', click: '#go', delay: 30 }] }],
              criteria: { visual: true, targets: [] },
            },
          ],
        })
      }
      if (d.blueprint) {
        assert.deepEqual(d.frame, designFrame)
        if (reviews === 0) {
          assert.equal(d.button, '#go')
          assert.equal(d.priorRepairs, undefined)
          assert.equal(images.length, 6)
          assert.match(images.at(-1)!, /01-button-pressed\.png$/)
        } else {
          assert.equal(images.length, 2)
          assert.deepEqual(
            d.priorRepairs,
            reviews === 1 ? ['按钮：加厚下沿', '材质：补高光'] : ['材质：补高光'],
          )
        }
        const good = { verdict: 'match', evidence: '切角保留', fix: '' }
        const buttons = ++reviews === 1 ? { verdict: 'missing', evidence: '按键扁平', fix: '加厚下沿' } : good
        const materials = reviews < 3 ? { verdict: 'missing', evidence: '无高光', fix: '补高光' } : good
        return schema.parse({ composition: good, buttons, materials, typography: good })
      }
      assert.equal(concepts, 1)
      assert.equal(d.method.layout, 'recompose')
      assert.ok(d.referenceImage)
      if (++attempts > 1) {
        assert.match(JSON.stringify(d.history), attempts === 2 ? /加厚下沿/ : /补高光/)
        assert.equal(
          images[d.repairImage - 1],
          join(input.output, 'evidence', 'round-' + (attempts - 1), '1', '01.png'),
        )
        assert.equal(d.drafts.repair, '上次试改')
        assert.deepEqual(
          d.designRepairs,
          attempts === 2 ? ['按钮：加厚下沿', '材质：补高光'] : ['材质：补高光'],
        )
      }
      const variants = [
        'margin-left:0',
        'margin-left:200px',
        'margin-left:220px;border-bottom:5px solid',
        'margin-left:220px;border-bottom:5px solid;border-top:2px solid white',
      ]
      const edits = [{ path: 'game.css', before: variants[attempts - 1], after: variants[attempts] }]
      return schema.parse({
        reason: goal,
        action: {
          tool: 'trial',
          title: goal,
          hypothesis: goal,
          from: d.drafts.repair,
          edits,
          refinement: '',
        },
      })
    }
    const model = new PiModel({ skillsRoot: join(process.cwd(), 'skills') }, ask)
    model.concept = async (_, output, image, request) => {
      assert.equal(attempts, 0)
      assert.equal(request?.required, true)
      assert.deepEqual(request?.frame, designFrame)
      assert.equal(image, join(output, 'evidence', 'round-0', '1', '01.png'))
      concepts++
      const blueprint = {
        frame: designFrame,
        composition: '右侧',
        buttons: '切角',
        materials: '钢',
        typography: '粗体',
        states: '按下',
      }
      await writeFile(join(output, 'concept.png'), await readFile(image))
      await writeFile(
        join(output, 'concept.json'),
        JSON.stringify({
          image: 'concept.png',
          accepted: true,
          provider: 'fixture',
          model: 'fixture',
          reason: '通过',
          prompt: '画整屏',
          frame: designFrame,
          blueprint,
        }),
      )
      return 'concept.png'
    }
    const status = await execute(
      { ...input, goal, rounds: 3, patience: 2, edit: ['game.css'] },
      {
        model,
        planner: model.planner,
        visualReview: 'preview',
        imageMode: 'auto',
        signal: AbortSignal.timeout(60000),
        log() {},
        report: async () => {},
      },
    )
    const result = await summary(input.output)
    assert.equal(status, 'passed', result.reason)
    assert.equal(reviews, 3)
    assert.equal(result.best, 3)
    assert.deepEqual(result.concept?.frame, designFrame)
    assert.deepEqual(result.rounds[result.best].previewFrame, { scene: 1, step: 0 })
    assert.equal(result.rounds[result.best].testedButton, '#go')
    const shots = await buttonFrames(input.output, result.best, 1, 0)
    assert.equal(new Set(shots).size, 4)
    await assert.rejects(buttonFrames(input.output, result.best, 0, 0))
    await writeFile(
      join(input.output, 'evidence', 'round-3', '1', '01-button-hover.png'),
      Buffer.from(shots[0].split(',')[1], 'base64'),
    )
    await assert.rejects(buttonFrames(input.output, result.best, 1, 0), /与记录不一致/)
  },
)

test(
  '对稿断线和返修：未决稿可重验，已拒稿仅供继续编辑；输入变化或篡改即失效',
  { timeout: 90000 },
  async (t) => {
    const input = await game(t)
    const goal = '重做开局按钮',
      file = 'game.css'
    const designFrame = { scenario: '主视口', step: '首屏' }
    await writeFile(
      join(input.site, 'index.html'),
      '<link rel="stylesheet" href="game.css"><button id="go">开始</button>',
    )
    await writeFile(join(input.site, file), 'button{width:150px;height:60px;margin-left:0}')
    let proposals = 0,
      checks = 0,
      concepts = 0
    const ask: Ask = async (schema, _, payload) => {
      const data = payload as Record<string, unknown>
      if ('blueprint' in data) {
        if (++checks === 1) throw Error('连接中断')
        const pass = { verdict: 'match', evidence: '符合', fix: '' }
        const buttons = checks === 3 ? { verdict: 'missing', evidence: '无边线', fix: '加边线' } : pass
        return schema.parse({ composition: pass, materials: pass, typography: pass, buttons })
      }
      if ('partialFiles' in data) {
        proposals++
        const from = (data.drafts as { repair?: string }).repair
        if (proposals > 1) {
          assert.equal(from, '上次试改')
          assert.deepEqual(data.designRepairs, ['按钮：加边线'])
          assert.equal(data.repairImage, undefined)
        }
        return schema.parse({
          reason: goal,
          action: {
            tool: 'trial',
            title: goal,
            hypothesis: goal,
            refinement: '',
            from,
            edits: from
              ? [{ path: file, before: 'margin-left:240px', after: 'margin-left:240px;border:4px solid red' }]
              : [{ path: file, before: 'margin-left:0', after: 'margin-left:240px' }],
          },
        })
      }
      return schema.parse({
        reason: goal,
        actions: [
          {
            title: goal,
            brief: goal,
            tool: 'experiment',
            files: [file],
            scenes: [],
            reuse: [],
            criteria: { visual: true, targets: [] },
          },
        ],
      })
    }
    const model = new PiModel({ skillsRoot: join(process.cwd(), 'skills') }, ask)
    model.concept = async (_, dir, image) => {
      concepts++
      await writeFile(join(dir, 'concept.png'), await readFile(image))
      await writeFile(
        join(dir, 'concept.json'),
        JSON.stringify({
          image: 'concept.png',
          accepted: true,
          blueprint: {
            frame: designFrame,
            composition: '重排',
            buttons: '切角',
            materials: '钢',
            typography: '粗',
            states: '聚焦',
          },
        }),
      )
      return 'concept.png'
    }
    const deps = {
      model,
      planner: model.planner,
      log() {},
      imageMode: 'auto' as const,
      visualReview: 'preview' as const,
      signal: AbortSignal.timeout(75000),
      report: async () => {},
    }
    await assert.rejects(execute({ ...input, goal, edit: [file] }, deps), /连接中断/)
    assert.equal((await summary(input.output)).best, 0)
    assert.equal(await readFile(join(input.output, 'changes.patch'), 'utf8'), '')
    const source = {
      output: input.output,
      status: 'failed',
      checkpoint: true,
      archiveDigest: await archiveDigest(input.output),
    } as Job
    assert.ok(await pendingReview(source))
    const output = input.output + '-resume'
    const status = await execute(
      { ...input, edit: undefined, output, config: join(input.output, 'project.json'), feedback: goal },
      { ...deps, pendingReview: () => pendingReview(source) },
    )
    assert.equal(status, 'passed')
    assert.equal(proposals, 1)
    assert.equal(concepts, 1)
    assert.equal(checks, 2)
    assert.equal((await summary(output)).best, 1)
    const partial = input.output + '-partial'
    const resume = {
      ...input,
      edit: undefined,
      rounds: 1,
      config: join(input.output, 'project.json'),
      feedback: goal,
    }
    assert.equal(
      await execute({ ...resume, output: partial }, { ...deps, pendingReview: () => pendingReview(source) }),
      'partial',
    )
    const rejected = {
      ...source,
      status: 'partial' as const,
      output: partial,
      archiveDigest: await archiveDigest(partial),
    }
    assert.equal(await pendingReview(rejected), undefined)
    assert.equal(await repairDraft(rejected, 'a'.repeat(64)), undefined)
    assert.equal(await readFile(join(partial, 'changes.patch'), 'utf8'), '')
    const finished = partial + '-fixed'
    let digest = ''
    const repaired = await execute(
      { ...resume, config: join(partial, 'project.json'), output: finished },
      { ...deps, repairDraft: (hash) => repairDraft(rejected, (digest = hash)) },
    )
    assert.equal(repaired, 'passed')
    assert.equal(concepts, 1)
    assert.equal(proposals, 2)
    assert.equal(checks, 4)
    assert.match(
      await readFile(join(finished, 'play', file), 'utf8'),
      /margin-left:240px;border:4px solid red/,
    )
    const previous = join(partial, 'run.json')
    await writeFile(previous, (await readFile(previous, 'utf8')) + ' ')
    assert.equal(await repairDraft(rejected, digest), undefined)
    const record = join(input.output, 'run.json')
    await writeFile(record, (await readFile(record, 'utf8')) + ' ')
    assert.equal(await pendingReview(source), undefined)
  },
)

const question = {
  title: '确认距离',
  tool: 'ask',
  prompt: '每次移动多远？',
  options: ['12', '15'],
  recommended: 0,
  reason: '会影响关卡长度',
}
const finish = { title: '交付', tool: 'finish', reply: '仅交付方案', complete: true }
test('Unity 快照排除缓存和非工程内容，自动范围不读 Editor、插件或凭据，手选清单优先', async (t) => {
  const { site, output } = await game(t)
  for (const dir of ['Assets/Editor', 'Assets/Plugins', 'ProjectSettings', 'Packages', 'Library'])
    await mkdir(join(site, dir), { recursive: true })
  await writeFile(join(site, 'ProjectSettings/ProjectVersion.txt'), 'm_EditorVersion: 6000.3.25f1')
  await writeFile(
    join(site, 'ProjectSettings/EditorBuildSettings.asset'),
    '  - enabled: 0\n    path: Assets/Hidden.unity\n  - enabled: 1\n    path: Assets/Main.unity\n',
  )
  for (const path of [
    'Assets/Main.unity',
    'Assets/Ui.cs',
    'Assets/Editor/Build.cs',
    'Assets/Plugins/Code.cs',
    'Library/cache',
    'Packages/manifest.json',
  ])
    await writeFile(join(site, path), '{}')
  await writeFile(join(site, 'Assets/Data.json'), '{"password":"example-only"}')
  assert.deepEqual((await identify(site)).scenes, ['Assets/Main.unity'])
  const ws = await Workspace.create(site, output)
  assert.equal(ws.info.entry, 'Assets/Main.unity')
  assert.deepEqual(ws.catalog, ['Assets/Data.json', 'Assets/Main.unity', 'Assets/Ui.cs'])
  await ws.snapshot()
  await assert.rejects(ws.investigate('Assets/Data.json'), /私密/)
  await assert.rejects(readFile(join(ws.root, 'Library/cache')))
  await assert.rejects(readFile(join(ws.root, 'main.ts')))
  const limited = await Workspace.create(site, output + '-limited', ['Assets/Ui.cs'])
  assert.equal(limited.autonomous, false)
  await assert.rejects(limited.investigate('Assets/Main.unity'), /范围/)
})

test(
  '自动调查的多阶段任务共用预算、延续旧指标、重新选文件并汇总净差异',
  {
    skip: !process.env.GAMEEVOLVE_BROWSER,
  },
  async (t) => {
    const { edit: _, ...input } = await game(t)
    await writeFile(join(input.site, 'secret.json'), '{"private":"should not be read"}')
    const learned: string[] = []
    const trace: string[] = []
    let calls = 0
    const ask: Ask = async (schema, __, payload) => {
      const d = payload as Record<string, any>
      assert.doesNotMatch(JSON.stringify(d), /secret.json|should not be read/)
      const first = calls < 2
      const path = first ? 'config.ts' : 'main.ts'
      if (++calls > 4) throw Error('unexpected call')
      if (calls % 2) {
        assert.equal(d.remainingRounds, first ? 2 : 1)
        if (!first) assert.equal(d.activeGoal, '提升等级', trace.slice(-12).join('\n'))
        return schema.parse({
          reason: '检查变化',
          agenda: first
            ? [
                { id: 'movement', title: '修改步长' },
                { id: 'level', title: '提升等级', after: ['movement'] },
              ]
            : undefined,
          actions: [
            {
              tool: 'experiment',
              title: first ? '修改步长' : '提升等级',
              brief: '核对点击后状态',
              scenes: first
                ? [{ id: '玩法', state: 'readState', seed: 'abc', steps: [{ id: '移动', click: '#go' }] }]
                : [],
              goalId: first ? 'movement' : 'level',
              files: [path],
              reuse: [],
              criteria: {
                visual: false,
                targets: [
                  {
                    metric: 'state',
                    scenario: first ? '玩法' : '*',
                    step: first ? '移动' : '*',
                    key: first ? 'distance' : 'level',
                    op: 'eq',
                    value: first ? 12 : 2,
                  },
                ],
              },
            },
          ],
        })
      }
      assert.deepEqual(Object.keys(d.files), [path])
      assert.equal(d.observedPatterns.length, 1)
      assert.match(d.observedPatterns[0], /Unity · 玩法状态/)
      return schema.parse({
        reason: '小步验证',
        action: {
          tool: 'trial',
          title: '修改',
          hypothesis: '核验状态',
          refinement: '',
          edits: [{ path, before: first ? 'number=10' : 'level:1', after: first ? 'number=12' : 'level:2' }],
        },
      })
    }
    const model = new PiModel({ skillsRoot: 'absent' }, ask)
    const status = await execute(
      { ...input, goal: '步长改为12，等级改为2', access: 'auto', state: 'readState' },
      {
        model,
        experience: [
          { engine: 'unity', topic: 'state', method: 'logic', result: 'verified' },
          { engine: 'web', topic: 'visual', method: 'layout', result: 'missed' },
        ],
        observed: (batch) => learned.push(...batch.map((e) => [e.engine, e.topic, e.result].join(':'))),
        planner: model.planner,
        signal: AbortSignal.timeout(60000),
        log: (line) => trace.push(line),
        report: async () => {},
      },
    )
    const result = JSON.parse(await readFile(join(input.output, 'run.json'), 'utf8'))
    assert.equal(status, 'passed', JSON.stringify([result.stages, result.rounds.map((r: any) => r.reason)]))
    assert.deepEqual(
      result.rounds.map((r: { index: number }) => r.index),
      [0, 1, 2],
    )
    assert.equal(result.best, 2)
    assert.equal(result.stages.length, 2)
    assert.deepEqual(learned, ['web:state:verified', 'web:state:verified'])
    assert.equal(result.criteria.targets.length, 2)
    assert.equal(result.changes.files.length, 2)
    assert.match(await readFile(join(input.site, 'config.ts'), 'utf8'), /10$/)
  },
)
test('任务级试玩上限：普通需求和明确请求有相同工具，禁止及额度不足时收窄', () => {
  for (const text of ['调整主菜单', '把“试玩”按钮放大', '怎么试玩', '优化游玩体验', '试玩版切换配色'])
    assert.equal(playModeFor(undefined, text), 'auto', text)
  assert.equal(playModeFor(undefined, '实机试玩第一关'), 'auto')
  assert.equal(playModeFor('deep', '不要自动试玩'), 'off')
  assert.equal(playModeFor('off', '帮我试玩'), 'off')
  const common = { title: '开局', tool: 'play', scene: { id: 'a', steps: [{ id: 'b' }] } }
  const action = {
    ...common,
    challenge: {
      key: 'score',
      metric: 'state',
      op: 'eq',
      value: 1,
      moves: [{ id: 'go', key: 'Space' }],
    },
  }
  for (const mode of ['auto', 'off', 'light', 'deep'] as const) {
    const spent = usage(mode)
    const schema = toolsFor(allowance(spent, false))
    const active = mode !== 'off'
    assert.equal(schema.plan.safeParse({ reason: '', actions: [action] }).success, active)
    assert.equal(schema.trial.safeParse({ reason: '', action }).success, active)
    assert.equal(schema.trial.safeParse({ reason: '', action: common }).success, mode !== 'off')
    assert.equal(
      schema.trial.safeParse({
        reason: '',
        action: { title: '探索', tool: 'inspect', explore: true },
      }).success,
      active,
    )
  }
  const spent = { ...usage('deep'), attempts: 11, probes: 3 }
  assert.equal(allowance(spent, true).searches, 0)
  const tester = new Playtester(true, { async boundary() {}, record() {} }, spent)
  assert.throws(() => tester.probe(false), /预算/)
  tester.steer('deep', '停止试玩')
  tester.steer('deep', '颜色调整')
  assert.equal(tester.budget.mode, 'off')
})

test(
  '目标试玩从失败恢复，绕开不安全按钮，并独立复现后才注册路线',
  { skip: !process.env.GAMEEVOLVE_BROWSER },
  async (t) => {
    const { edit: _, ...gameInput } = await game(t)
    const input = { ...gameInput, access: 'auto' as const }
    await writeFile(
      join(input.site, 'index.html'),
      `<meta charset="utf-8"><canvas></canvas>
 <button id="danger" onclick="gameState.score=3">购买</button>
 <script>
 window.gameState={score:0,lost:false,token:'private'}
 Object.defineProperty(gameState,'hp',{get(){throw Error('禁止调用 getter')}})
 document.onkeydown=e=>{if(e.key==='ArrowLeft')gameState.lost=true;if(e.key==='ArrowRight')gameState.score++}
 </script>`,
    )
    let n = 0
    const ask: Ask = async (schema, _, data, images) => {
      const p = data as Record<string, any>
      if (++n === 1)
        return schema.parse({
          reason: '观察',
          actions: [{ tool: 'inspect', title: '发现状态', explore: false }],
        })
      if (n === 2) {
        assert.ok(
          p.findings[0].data.unverifiedSourceHints.some(
            (h: any) => h.file === 'index.html' && h.fields.includes('score'),
          ),
        )
        assert.deepEqual(p.findings[0].data.state_fields.sort(), ['gameState.lost', 'gameState.score'])
        return schema.parse({
          reason: '过关',
          actions: [
            {
              tool: 'play',
              title: '验证操作',
              scene: { id: '过关', steps: [{ id: '开局' }] },
              challenge: {
                metric: 'state',
                key: 'gameState.score',
                op: 'gte',
                value: 3,
                depth: 4,
                moves: [
                  { id: '试按', click: '#danger' },
                  { id: '向左', key: 'ArrowLeft' },
                  { id: '向右', key: 'ArrowRight' },
                ],
              },
            },
          ],
        })
      }
      assert.equal(n, 3)
      assert.deepEqual(p.project.testedRoutes, ['过关'])
      assert.equal(p.project.play.searches, 1)
      assert.deepEqual(images, [])
      const report = p.findings[0].data
      assert.equal(report.attempts, 6)
      assert.equal(report.episodes, 4)
      assert.deepEqual(
        report.trace.map((frame: { actual: number }) => frame.actual),
        [0, 1, 2, 3],
      )
      assert.equal(report.trace.at(-1).step, '3 · 向右')
      assert.equal(report.verified, true)
      assert.ok(report.history.some((a: any) => a.outcome === 'blocked'))
      assert.ok(report.history.some((a: any) => a.outcome === 'lost'))
      assert.equal(report.history.filter((a: any) => a.outcome === 'lost').length, 1)
      assert.deepEqual(report.history.at(-1).actions, ['向右', '向右', '向右'])
      assert.ok(!JSON.stringify(report).includes('private'))
      return schema.parse({ reason: '已复现', actions: [finish] })
    }
    const model = new PiModel({ skillsRoot: 'absent' }, ask)
    const signal = AbortSignal.timeout(90000)
    const controller = new Controller(signal, () => {})
    assert.equal(
      await execute(
        { ...input, goal: '只规划，试玩达到3分' },
        { model, planner: model.planner, controller, signal, log() {}, async report() {} },
      ),
      'passed',
    )
    assert.equal(controller.current.playtests?.at(-1)?.outcome, 'verified')
    assert.equal(controller.current.trails?.length, 1)
    assert.equal(controller.current.usage?.attempts, 6)
    assert.equal(n, 3)
  },
)
test(
  '连续三步只开一局加一次复测，历史路线仅用于排序，旧版本不能代替新证据',
  { skip: !process.env.GAMEEVOLVE_BROWSER },
  async (t) => {
    const { site, output, browser } = await game(t)
    const source = (points: number) => `<canvas></canvas><script>
      let score = 0, lost = false
      window.readState = () => ({ score, lost })
      document.onkeydown = e => e.key === 'ArrowRight' ? score += ${points} : lost = true
    </script>`
    await writeFile(join(site, 'index.html'), source(1))
    const adapter = new Browser(browser, false)
    t.after(() => adapter.close())
    const first = ScenarioSchema.parse({
      id: 'base',
      width: 500,
      height: 300,
      state: 'readState',
      steps: [{ id: '观察' }],
    })
    const project = ProjectSchema.parse({
      name: 'demo',
      goal: '验证',
      editable: [],
      style: { name: 'demo', brief: '目录', rules: ['实测'] },
      scenarios: [first],
    })
    const trails: Trail[] = []
    const seek = async (id: string) => {
      const probe = new Investigator(adapter, site, join(output, id), first)
      const tester = new Playtester(
        false,
        {
          async boundary() {},
          record() {},
          trails: () => trails,
          remember: (v) => trails.push(v),
        },
        usage('light'),
      )
      const goal = {
        metric: 'state' as const,
        key: 'score',
        op: 'gte' as const,
        value: 3,
        depth: 3,
        moves: [
          { id: '失败', key: 'ArrowLeft' },
          { id: '前进', key: 'ArrowRight' },
        ],
      }
      const base = { id, steps: [{ id: '准备' }] }
      const result = await tester.seek(probe, base, project, goal)
      await assert.rejects(tester.seek(probe, { ...base, id: '额外' }, project, goal), /不再允许/)
      return result
    }
    const initial = await seek('第一次')
    assert.equal(initial.verified, true)
    assert.equal(initial.recalled, false)
    const again = await seek('第二次')
    assert.equal(again.recalled, true)
    assert.equal(again.episodes, 2)
    assert.equal(again.attempts, 4)
    assert.equal(again.verified, true)
    assert.equal(again.evidence?.captures[0].frames.length, 4)
    assert.deepEqual(await readdir(join(output, '第二次', 'evidence', 'scout-1')), [])
    await writeFile(join(site, 'index.html'), source(0))
    const changed = await seek('新版本')
    assert.equal(changed.recalled, true)
    assert.equal(changed.verified, false)
    assert.equal(trails.length, 2)
  },
)

test('首次命中后复测漂移不登记成功路线，也不会消耗额外预算', async () => {
  const scenario = ScenarioSchema.parse({ id: 'base', width: 500, height: 300, steps: [{ id: 'entry' }] })
  const project = ProjectSchema.parse({
    name: 'demo',
    goal: '验证',
    editable: [],
    style: { name: 'demo', brief: '目录', rules: ['实测'] },
    scenarios: [scenario],
  })
  let count = 0
  const probe = new Investigator(
    {
      async inspect() {
        throw Error('unused')
      },
      async explore() {},
      async close() {},
      async replay(_, scene, _out, options) {
        count++
        const captured = {
          scenario: scene.id,
          timing_ms: null,
          duration_ms: 10,
          video: null,
          errors: [],
          frames: scene.steps.map((step, i) => ({
            step: step.id,
            state: { score: i ? count : 0 },
            probes: {},
            time_ms: 0,
            image: 'shot.png',
          })),
        }
        await options?.next?.(captured)
        return captured
      },
    },
    '.',
    '.',
    scenario,
  )
  const tester = new Playtester(false, { async boundary() {}, record() {} }, usage('light'))
  const result = await tester.seek(probe, { id: 'try', steps: [{ id: 'setup' }] }, project, {
    metric: 'state',
    key: 'score',
    op: 'gte',
    value: 1,
    moves: [{ key: 'Space', id: 'collect' }],
    depth: 1,
  })
  assert.equal(result.history.at(-1)?.outcome, 'unstable')
  assert.equal(result.verified, false)
  assert.equal(count, 2)
  assert.equal(probe.routes.size, 0)
})
test('只规划、直接执行与深度访谈是用户策略，不是固定开发流程', async (t) => {
  assert.equal(strategyFor('auto', '先 grill 我'), 'grill')
  assert.equal(strategyFor('auto', '直接执行'), 'direct')
  assert.equal(strategyFor('auto', '只做规划，暂时别动手'), 'plan')
  assert.equal(strategyFor('auto', '让角色移动更快'), 'auto')
  assert.equal(strategyFor('direct', '先讲解一下吧'), 'plan')
  assert.equal(strategyFor('auto', '先别改 UI，改玩法'), 'auto')
  const input = await game(t)
  const faux = createFauxCore({ tokensPerSecond: Infinity })
  const response = (
    actions: (typeof question | typeof finish | { tool: string; title: string; query: string })[],
  ) =>
    fauxAssistantMessage(fauxToolCall('submit_result', { reason: '核对需求', actions }), {
      stopReason: 'toolUse',
    })
  faux.setResponses([
    response([{ tool: 'search', title: '找速度', query: 'increment' }, question]),
    response([finish]),
  ])
  const signal = AbortSignal.timeout(15000)
  const ask: Ask = (schema, prompt, data) =>
    submit(faux.getModel(), faux.streamSimple, signal, schema, prompt, data, [])
  const model = new PiModel({ skillsRoot: 'absent' }, ask)
  let outcome = ''
  const controller = new Controller(signal, (s) => {
    if (!s.question) return
    const q = s.question
    setImmediate(() => {
      assert.equal(faux.state.callCount, 1)
      controller.command({ kind: 'answer', id: q.id, text: '12' })
    })
  })
  const status = await execute(
    { ...input, goal: '只规划，先确认距离' },
    {
      controller,
      model,
      planner: model.planner,
      signal,
      log: () => {},
      report: async () => assert.fail('只读不生成实验报告'),
      outcome: (v) => (outcome = v),
    },
  )
  assert.equal(status, 'passed')
  assert.equal(outcome, finish.reply)
  assert.equal(controller.current.readonly, true)
  assert.equal(controller.current.answers[0].answer, '12')
  assert.equal(faux.state.callCount, 2)
  assert.ok(!(await readdir(input.output)).includes('run.json'))
})

test(
  '无模型决策的途中引导不会通过关键词触发生图',
  {
    skip: !process.env.GAMEEVOLVE_BROWSER,
  },
  async (t) => {
    const input = await game(t)
    const unused = async (): Promise<never> => {
      throw Error('不应触发额外步骤')
    }
    let concepts = 0
    let guided = false
    let decisions = 0
    const status = await execute(
      { ...input, goal: '检查首屏' },
      {
        imageMode: 'auto',
        steer: (stage) => {
          if (guided || stage !== '基线评审') return []
          guided = true
          return ['先生成示意图']
        },
        model: {
          direct: unused,
          propose: unused,
          review: async () => {},
          async concept(_, output, image) {
            assert.equal(output, input.output)
            assert.equal((await readFile(image)).toString('hex', 0, 8), '89504e470d0a1a0a')
            concepts++
            return null
          },
        },
        planner: {
          trial: unused,
          plan: async () => ({
            reason: ++decisions === 1 ? '只查首屏' : '证据已足够，不额外生图',
            knowledge: [],
            actions: [
              {
                tool: 'experiment',
                title: '检查',
                brief: '检查首屏',
                criteria: { visual: true, targets: [] },
                scenes: [],
                reuse: [],
              },
            ],
          }),
        },
        log() {},
        report: async () => {},
      },
    )
    assert.equal(status, 'passed')
    assert.equal(decisions, 2)
    assert.equal(concepts, 0)
  },
)

test(
  '从搜索、试玩、提问到纯玩法试改；TypeScript 按需编译、未选文件不参与编辑、无视觉模型调用',
  {
    skip: !process.env.GAMEEVOLVE_BROWSER,
  },
  async (t) => {
    const input = await game(t)
    const signal = AbortSignal.timeout(35000)
    let calls = 0
    const play = { id: '移动测试', state: 'readState', steps: [{ id: '移动后', click: '#go' }] }
    const criteria = {
      visual: false,
      targets: [
        { scenario: '移动测试', step: '移动后', key: 'distance', metric: 'state', op: 'eq', value: 12 },
      ],
    }
    const ask: Ask = async (schema, _, data, images) => {
      const d = data as Record<string, any>
      ++calls
      switch (calls) {
        case 1:
          return schema.parse({
            reason: '检查状态接口',
            actions: [
              { tool: 'search', title: '找步长', query: 'increment' },
              { tool: 'inspect', title: '读取首屏', explore: false },
              { tool: 'play', title: '测量原值', scene: play },
            ],
          })
        case 2:
          assert.ok(images.length)
          assert.match(JSON.stringify(d.findings), /"distance":10/)
          return schema.parse({ reason: '明确目标', actions: [question] })
        case 3:
          assert.equal(d.answers[0].answer, '12')
          return schema.parse({
            reason: '实测距离',
            actions: [
              {
                tool: 'experiment',
                title: '在副本修改',
                brief: '步长改为12',
                files: ['config.ts'],
                criteria,
                scenes: [],
                reuse: [play.id],
              },
            ],
          })
        case 4:
          assert.deepEqual(images, [])
          assert.deepEqual(Object.keys(d.files), ['config.ts'])
          assert.equal(d.measurements[1].frames[0].state.distance, 10)
          return schema.parse({
            reason: '确认影响范围',
            action: { tool: 'read', title: '确认引用', path: 'main.ts' },
          })
        case 5:
          assert.deepEqual(images, [])
          return schema.parse({
            reason: '仅改常量',
            action: {
              tool: 'trial',
              title: '试改',
              hypothesis: '点击后移动 12',
              refinement: '',
              edits: [{ path: 'config.ts', before: 'number=10', after: 'number=12' }],
            },
          })
        default:
          throw Error('不应调用总设计、视觉盲审或额外规划')
      }
    }
    const controller = new Controller(signal, (s) => {
      const id = s.question?.id
      if (id) setImmediate(() => controller.command({ kind: 'answer', id, text: '12' }))
    })
    const model = new PiModel({ skillsRoot: 'absent' }, ask)
    const status = await execute(
      { ...input, goal: '先 grill 我再修改移动距离' },
      {
        controller,
        planner: model.planner,
        signal,
        model,
        log: () => {},
        report: async () => {},
      },
    )
    assert.equal(status, 'passed')
    assert.equal(calls, 5)
    assert.equal(controller.current.readonly, false)
    assert.ok(controller.current.steps.every((s) => s.status === 'done'))
    assert.match(await readFile(join(input.output, 'play', 'config.ts'), 'utf8'), /12$/)
    assert.match(await readFile(join(input.site, 'config.ts'), 'utf8'), /10$/)
  },
)

test('先验措辞不能代替证据或授权；同一工具目录允许不同策略', () => {
  const requests = [
    ['前期有点闷', '感觉缺少选择', '改善玩法'],
    ['更高级一些', '美化主菜单', '整体改为水彩画风'],
    ['第一关通不过', '关卡难度不均', '节奏和成长有问题'],
    ['命中反馈拖沓', '输入有延迟', '改善操作手感'],
    ['提高可读性', '字体太糊', '小屏字看不清'],
    ['整理结构', '模块耦合严重', '代码越来越难维护'],
  ]
  for (const unity of [false, true])
    for (const group of requests)
      for (const goal of group) {
        const tools = toolsFor(allowance(usage(playModeFor(undefined, goal)), unity))
        assert.ok(tools.capabilities(false).some((c) => c.tool === 'play'))
        assert.ok(tools.capabilities(false).some((c) => c.tool === 'analyze'))
        assert.equal(strategyFor(undefined, goal), 'auto')
      }
  const restricted = toolsFor(allowance(usage('off'), false), {
    canAsk: false,
    canDesign: false,
    canGenerate: false,
    planningOnly: true,
  })
  assert.deepEqual(
    restricted
      .capabilities(false)
      .map((t) => t.tool)
      .sort(),
    ['analyze', 'finish', 'inspect', 'read', 'search'],
  )
  assert.equal(
    restricted.plan.safeParse({ reason: '', actions: [{ tool: 'concept', title: '图' }] }).success,
    false,
  )
  const initial = resolveMethod({ layout: 'recompose', art: 'refine' }, undefined, 'initial', false)
  assert.equal(initial.visualScope, undefined)
  assert.equal(initial.method.layout, 'recompose')
  assert.throws(() => resolveMethod({ art: 'redirect' }, undefined, 'initial', false))
  assert.throws(() => resolveMethod({ assets: 'illustration' }, undefined, 'initial', false))
  assert.throws(() => resolveMethod({ layout: 'recompose' }, undefined, false, false))
  const art = resolveMethod({ layout: 'preserve', art: 'redirect', edit: 'file' }, undefined, true, false)
  assert.equal(art.visualScope, 'balanced')
  assert.equal(art.method.layout, 'preserve')
  assert.throws(() => resolveMethod({ art: 'redirect' }, undefined, true, true))
  const pinned = { visualScope: 'small' as const, instructions: [], values: {} }
  assert.equal(
    resolveMethod({ layout: 'recompose', edit: 'file' }, pinned, true, false).method.edit,
    'fragments',
  )
  assert.equal(resolveMethod({ edit: 'file' }, undefined, false, false).method.edit, 'file')
  assert.equal(resolveMethod({ edit: 'file' }, pinned, false, false).method.edit, 'file')
  assert.equal(resolveMethod({}, { ...pinned, visualScope: 'large' }, false, false).visualScope, undefined)
})

test('动态目标图只允许已就绪节点；可换序、增补、删除可选工作，不可伪造完成或形成环', () => {
  const a = { id: 'a', title: '主路径' },
    b = { id: 'b', title: '对照', after: ['a'] },
    c = { id: 'c', title: '探索', optional: true }
  const base = revise(emptyBoard(), { reason: '有两条独立路径', agenda: agendaSchema.parse([a, b, c]) })
  assert.throws(() => activate(base, '提前执行', 'b'), /就绪/)
  const stage = activate(base, '执行', 'a')
  assert.deepEqual(settle(stage, false).done, [])
  const completed = settle(stage, true)
  assert.throws(() => revise(completed, { reason: '绕过', agenda: [] }), /必要目标/)
  assert.throws(
    () => revise(completed, { reason: '环', agenda: agendaSchema.parse([{ ...b, after: ['b'] }]) }),
    /循环/,
  )
  assert.throws(
    () => revise(completed, { reason: '丢失', agenda: agendaSchema.parse([{ ...b, after: ['missing'] }]) }),
    /不存在/,
  )
  const next = revise(completed, {
    reason: '先补充观测',
    agenda: agendaSchema.parse([
      { ...b, after: ['a', 'd'] },
      { id: 'd', title: '采样' },
    ]),
  })
  assert.deepEqual(
    readyNodes(next).map((n) => n.id),
    ['d'],
  )
  assert.deepEqual(
    readyNodes(settle(activate(next, '复测', 'd'), true)).map((n) => n.id),
    ['b'],
  )
  assert.deepEqual(next.done, ['a'])
  const previous = {
    visual: true,
    targets: [{ metric: 'ready' as const, op: 'gte' as const, scenario: '*', step: '*', key: '*', value: 2 }],
  }
  const combined = combineCriteria(previous, { visual: false, targets: [] }, ['原场景', '战斗'], true)
  assert.equal(combined.visual, true)
  assert.deepEqual(
    combined.targets.map((t) => t.scenario),
    ['原场景', '战斗'],
  )
  assert.equal(previous.targets[0].scenario, '*')
})

test('分段编辑只接受唯一有序的原文锚点，保留 CRLF，禁止截断视图整文件写入', () => {
  const files = { 'big.js': 'start\r\nA\r\nA\r\nend\r\n', 'b.css': 'body{}' }
  const view = editorView(files, 14)
  assert.equal(view.files['b.css'], files['b.css'])
  const span = view.partialFiles['big.js']
  assert.equal(span.length, files['big.js'].length)
  assert.equal(span.tail, files['big.js'].slice(span.tailOffset))
  const partial = new Set(Object.keys(view.partialFiles))
  const edit = (before: string, through?: string) =>
    exactEdits(files, [{ path: 'big.js', before, through, after: 'fine\nok' }], partial)[0]
  assert.deepEqual(edit('start\nA', 'A\nend'), {
    path: 'big.js',
    before: 'start\r\nA\r\nA\r\nend',
    after: 'fine\r\nok',
  })
  assert.throws(() => edit('A'), /不唯一/)
  assert.throws(() => edit('end', 'start'), /不重叠/)
  assert.throws(() => edit('not present'), /没有原样匹配/)
  assert.throws(() => edit(''), /整份替换/)
})

test(
  '大文件首次提案语法错误不扣轮数；未达标的候选能继续修，实测后才保留',
  { skip: !process.env.GAMEEVOLVE_BROWSER },
  async (t) => {
    const input = await game(t)
    const start = 'export const increment:number=10'
    const large = start + '\r\n//' + 'p'.repeat(195000) + '\r\n'
    await writeFile(join(input.site, 'config.ts'), large)
    let trials = 0
    const ask: Ask = async (schema, _, data) => {
      const d = data as Record<string, any>
      if (!d.files)
        return schema.parse({
          reason: '测一下移动距离',
          actions: [
            {
              tool: 'experiment',
              title: '确认位移',
              brief: '距离为 12',
              files: ['config.ts'],
              reuse: [],
              scenes: [{ id: '游戏', state: 'readState', steps: [{ id: '按钮', click: '#go' }] }],
              criteria: {
                visual: false,
                targets: [
                  { scenario: '游戏', step: '按钮', metric: 'state', key: 'distance', op: 'eq', value: 12 },
                ],
              },
            },
          ],
        })
      assert.equal(d.partialFiles['config.ts'].length, large.length)
      assert.ok(d.files['config.ts'].length < 56000)
      assert.ok(++trials <= 3)
      if (trials === 2) assert.match(JSON.stringify(d.findings), /新增语法错误/)
      if (trials === 3) assert.equal(d.drafts.repair, '上次试改')
      assert.equal(d.remainingRounds, trials === 3 ? 1 : 2)
      return schema.parse({
        reason: '微调数字',
        action: {
          tool: 'trial',
          title: '试走',
          hypothesis: '步长应为12',
          refinement: '',
          ...(trials === 3 && { from: d.drafts.repair }),
          edits: [
            {
              path: 'config.ts',
              before: trials === 3 ? 'number=11' : 'number=10',
              after: trials === 1 ? 'number=)' : trials === 2 ? 'number=11' : 'number=12',
            },
          ],
        },
      })
    }
    const model = new PiModel({ skillsRoot: 'absent' }, ask)
    const status = await execute(
      { ...input, goal: '改成12', state: 'readState' },
      {
        model,
        planner: model.planner,
        log: () => {},
        report: async () => {},
        signal: AbortSignal.timeout(60000),
      },
    )
    assert.equal(status, 'passed')
    assert.equal(trials, 3)
    assert.equal((await readFile(join(input.site, 'config.ts'), 'utf8')) === large, true)
    assert.equal(
      (await readFile(join(input.output, 'play', 'config.ts'), 'utf8')) ===
        large.replace('number=10', 'number=12'),
      true,
    )
  },
)

test(
  '先看实机版不消耗美术评审：挡住消失的控件和无变化补丁，复测后留下真实画面',
  { skip: !process.env.GAMEEVOLVE_BROWSER },
  async (t) => {
    const input = await game(t)
    const style = '#go { padding:20px; background:#222; color:white }'
    await writeFile(join(input.site, 'menu.css'), style)
    const htmlPath = join(input.site, 'index.html')
    await writeFile(htmlPath, '<link rel="stylesheet" href="menu.css">' + (await readFile(htmlPath, 'utf8')))
    let trials = 0,
      preview = false
    const ask: Ask = async (schema, _, data, images) => {
      const d = data as Record<string, any>
      assert.equal(d.constraints.visualReview, 'preview')
      assert.equal(d.constraints.canReview, false)
      if (!d.files)
        return schema.parse({
          reason: '先确认主菜单按钮还能操作。',
          actions: [
            {
              tool: 'experiment',
              title: '更换配色',
              brief: '深海蓝',
              files: ['menu.css'],
              reuse: [],
              scenes: [
                {
                  id: '主菜单',
                  state: 'readState',
                  steps: [{ id: '观察' }, { id: '再看一次' }, { id: '点击', click: '#go' }],
                },
              ],
              criteria: { visual: true, targets: [] },
              method: { layout: 'preserve' },
            },
          ],
        })
      assert.equal(images.length, d.gameScreens.length)
      assert.equal(d.gameScreens.flatMap((g: any) => g.frames).length, 4)
      assert.ok(d.gameScreens.length < 4)
      assert.equal(d.gameScreens[0].imageNumber, 1)
      assert.ok(!JSON.stringify(d.gameScreens).includes('.png'))
      assert.ok(++trials <= 3)
      return schema.parse({
        reason: '调整主色',
        action: {
          tool: 'trial',
          title: '试用蓝色',
          hypothesis: '给出实机样式',
          refinement: '',
          edits: [
            {
              path: 'menu.css',
              before: 'background:#222',
              after:
                trials === 1
                  ? 'display:none'
                  : trials === 2
                    ? 'background:#222 /* no change */'
                    : 'background:#0375be',
            },
          ],
        },
      })
    }
    const model = new PiModel({ skillsRoot: 'absent' }, ask)
    const status = await execute(
      { ...input, rounds: 3, stopAfter: 3, edit: ['menu.css'], goal: '主按钮换成深海蓝', state: 'readState' },
      {
        model,
        planner: model.planner,
        visualReview: 'preview',
        previewReady: () => {
          preview = true
        },
        log: () => {},
        report: async () => {},
        signal: AbortSignal.timeout(60000),
      },
    )
    assert.equal(status, 'passed')
    assert.equal(preview, true)
    assert.equal(trials, 3)
    const run = JSON.parse(await readFile(join(input.output, 'run.json'), 'utf8'))
    assert.equal(run.visualPreview, true)
    assert.deepEqual(
      run.rounds.map((r: any) => r.decision),
      ['baseline', 'rejected', 'rejected', 'accepted'],
    )
    assert.match(run.rounds[1].gate, /replay|regression/)
    assert.equal(run.rounds[2].gate, 'visual')
    assert.equal(run.rounds[3].visual.manual, true)
    assert.ok(run.rounds[3].visual.previewFrame)
    assert.equal(await readFile(join(input.site, 'menu.css'), 'utf8'), style)
    assert.equal(
      await readFile(join(input.output, 'play', 'menu.css'), 'utf8'),
      style.replace('#222', '#0375be'),
    )
  },
)

test(
  '新路径的错按钮只能换为上一步实机看到的本地控件，不改变验收要求或消耗修改轮数',
  { skip: !process.env.GAMEEVOLVE_BROWSER },
  async (t) => {
    const input = await game(t)
    let attempts = 0,
      repairs = 0
    const ask: Ask = async (schema, _, data) => {
      const d = data as Record<string, any>
      if (d.missing) {
        repairs++
        assert.equal(d.missing, '#go-fast')
        assert.deepEqual(d.choices, ['#go'])
        return schema.parse({ selector: '#go' })
      }
      if (!d.files)
        return schema.parse({
          reason: '验证移动',
          actions: [
            {
              tool: 'experiment',
              title: '前进',
              files: ['config.ts'],
              reuse: [],
              brief: '点击移动到12',
              scenes: [{ id: '第一关', state: 'readState', steps: [{ id: '前进', click: '#go-fast' }] }],
              criteria: {
                visual: false,
                targets: [
                  { scenario: '第一关', step: '前进', metric: 'state', key: 'distance', op: 'eq', value: 12 },
                ],
              },
            },
          ],
        })
      assert.equal(d.remainingRounds, 1)
      attempts++
      return schema.parse({
        reason: '改步长',
        action: {
          tool: 'trial',
          title: '走12',
          hypothesis: '步长变化',
          refinement: '',
          edits: [{ path: 'config.ts', before: '=10', after: '=12' }],
        },
      })
    }
    const model = new PiModel({ skillsRoot: 'absent' }, ask)
    const status = await execute(
      { ...input, rounds: 1, state: 'readState', goal: '前进12' },
      {
        model,
        planner: model.planner,
        log: () => {},
        report: async () => {},
        signal: AbortSignal.timeout(60000),
      },
    )
    assert.equal(status, 'passed')
    assert.equal(repairs, 1)
    assert.equal(attempts, 1)
    const project = JSON.parse(await readFile(join(input.output, 'project.json'), 'utf8'))
    assert.equal(project.scenarios.at(-1).steps[0].click, '#go')
    assert.equal(project.scenarios.at(-1).steps[0].guarded, true)
    const run = JSON.parse(await readFile(join(input.output, 'run.json'), 'utf8'))
    assert.equal(run.measured.retained[0].mean, 12)
  },
)

test('工作稿不共享改动，不跨文件权限；候选意见分裂时不按提交顺序择优', async () => {
  const base = { 'a.ts': 'const i = 1' }
  const drafts = new Drafts(base, false)
  drafts.update('A', [{ path: 'a.ts', before: '1', after: '2' }])
  drafts.update('B', [{ path: 'a.ts', before: '2', after: '3' }], 'A')
  assert.equal(drafts.changes('A')[0].after, 'const i = 2')
  assert.equal(drafts.changes('B')[0].before, base['a.ts'])
  assert.throws(() => drafts.update('B', [{ path: 'private', before: '2', after: '3' }]))
  assert.throws(() => drafts.candidates(['A', 'B'], 1))
  const one = { captures: [], visual: {}, issues: [], errors: [] }
  assert.equal(await winner([one, one], { visual: true, targets: [] }, async () => 'tie'), undefined)
  assert.equal(await winner([one, one], { visual: true, targets: [] }, async () => 'right'), 1)
  const contender = (value: number) => ({
    ...one,
    captures: [
      {
        scenario: '主场景',
        errors: [],
        timing_ms: null,
        duration_ms: 80,
        video: null,
        frames: [{ step: '响应', time_ms: 60, image: '01.png', probes: {}, state: { points: value } }],
      },
    ],
  })
  const pair = [contender(2), contender(3)]
  const metric = {
    metric: 'state' as const,
    op: 'between' as const,
    scenario: '*',
    step: '*',
    key: 'points',
    value: 1,
    upper: 4,
    prefer: 'max' as const,
  }
  const criteria = { visual: true, targets: [metric] }
  assert.equal(await winner(pair, criteria, async () => 'left'), undefined)
  assert.equal(await winner(pair, criteria, async () => 'dispute'), undefined)
  assert.equal(await winner(pair, criteria, async () => 'tie'), 1)
  let comparison = 0
  assert.equal(
    await winner([one, one, one], { visual: true, targets: [] }, async () =>
      ++comparison === 2 ? 'right' : 'left',
    ),
    undefined,
  )
})

test('时间线不跨越采样空洞或下一次输入，静态诊断不执行项目', () => {
  const frames = [
    { step: '前', time_ms: 10, state: { score: 1 } },
    { step: '触发', time_ms: 21, input_ms: 20, state: { score: 1 } },
    { step: '后', time_ms: 91, state: { score: 2 } },
  ]
  assert.equal(responseTime(frames, 1, 'score'), 71)
  assert.deepEqual(timeline(frames)[2].changed, ['score'])
  assert.equal(responseTime(frames, 1, 'unseen'), undefined)
  assert.equal(responseTime([...frames.slice(0, 2), { ...frames[2], input_ms: 87 }], 1, 'score'), undefined)
  assert.ok(analyze('x.ts', 'const broken = ;').syntax?.length)
  assert.deepEqual(analyze('x.ts', "import x from './local'; throw Error('must not run')").imports, [
    './local',
  ])
  assert.equal(analyze('x.json', '{').valid, false)
})

test(
  'Chrome：从实测返回重新规划；多步工作稿同源比选，赢家复测后交付，状态与时间线可核实',
  { skip: !process.env.GAMEEVOLVE_BROWSER },
  async (t) => {
    const input = await game(t)
    const signal = AbortSignal.timeout(90000)
    const controller = new Controller(signal, () => {})
    const goal = '需要优化成长节奏'
    let calls = 0
    const title = '比较步长'
    const scene = {
      id: '实测',
      state: 'readState',
      steps: [{ id: '前' }, { id: '移动', click: '#go', delay: 0, samples: [{ id: '反馈', delay: 30 }] }],
    }
    const target = {
      metric: 'state',
      key: 'distance',
      scenario: '实测',
      op: 'between',
      value: 11,
      upper: 15,
      prefer: 'max',
    }
    const experiment = {
      tool: 'experiment',
      title,
      brief: goal,
      files: ['config.ts'],
      scenes: [scene],
      reuse: [],
      criteria: {
        visual: false,
        targets: [
          { ...target, step: '移动' },
          { ...target, step: '反馈' },
          { metric: 'response_ms', scenario: '实测', key: 'distance', step: '移动', op: 'lte', value: 10000 },
        ],
      },
    }
    const ask: Ask = async (schema, _, data) => {
      const d = data as Record<string, any>
      const step = (action: unknown) => schema.parse({ reason: '按当前证据决策', action })
      const draft = (name: string, before: string, after: string, preview = false) =>
        step({
          tool: 'draft',
          title,
          name,
          preview,
          scene: '实测',
          edits: [{ path: 'config.ts', before, after }],
        })
      switch (++calls) {
        case 1:
          return schema.parse({ reason: '有可测目标', actions: [experiment] })
        case 2:
          assert.equal(d.measurements[1].frames[1].state.distance, 10)
          return step({ tool: 'replan', title, gap: '需要比较两个可行方案' })
        case 3:
          assert.equal(d.remainingRounds, 2)
          assert.equal(d.retainedCriteria.targets.length, 3)
          assert.match(d.findings[0].result, /比较两个/)
          return schema.parse({
            reason: '验证候选',
            actions: [
              {
                ...experiment,
                scenes: [],
                criteria: { visual: false, targets: [{ ...target, step: '移动' }] },
              },
            ],
          })
        case 4:
          return draft('快', '10', '11')
        case 5:
          assert.equal(d.drafts.active, '快')
          assert.match(d.files['config.ts'], /11$/)
          return draft('快', '11', '14', true)
        case 6:
          assert.match(d.findings[0].result, /未验收/)
          assert.equal(d.findings[0].data.samples[0].frames[1].state.distance, 14)
          assert.match(await readFile(join(input.output, 'play', 'config.ts'), 'utf8'), /10$/)
          return draft('慢', '10', '12')
        case 7:
          assert.equal(d.remainingRounds, 2)
          return step({
            tool: 'trial',
            title,
            hypothesis: '对比同源方案',
            candidates: ['快', '慢'],
            refinement: '',
            edits: [],
          })
        default:
          throw Error('unexpected step')
      }
    }
    const model = new PiModel({ skillsRoot: 'absent' }, ask)
    const status = await execute(
      { ...input, goal, state: 'readState' },
      { controller, model, planner: model.planner, signal, log() {}, report: async () => {} },
    )
    const result = JSON.parse(await readFile(join(input.output, 'run.json'), 'utf8'))
    assert.equal(status, 'passed', result.reason)
    assert.equal(result.stages.length, 2)
    assert.equal(result.best, 1)
    assert.equal(result.rounds[2].parent, 0)
    assert.equal(result.rounds[2].prototype, true)
    assert.equal(result.rounds[1].captures[1].frames[1].input, 'click')
    assert.equal(result.rounds[1].captures[1].frames[2].state.distance, 14)
    assert.equal(result.measured.retained[2].passed, 1)
    assert.match(await readFile(join(input.output, 'play', 'config.ts'), 'utf8'), /14$/)
    assert.match(await readFile(join(input.site, 'config.ts'), 'utf8'), /10$/)
  },
)

test(
  'Chrome：初次只看入口，补录开局路线后复用原提案并提供同版本的前后图',
  { skip: !process.env.GAMEEVOLVE_BROWSER },
  async (t) => {
    const input = await game(t)
    const goal = '统一开局后的状态栏'
    const html = join(input.site, 'index.html')
    await writeFile(
      html,
      '<link rel="stylesheet" href="game.css">' +
        (await readFile(html, 'utf8')) +
        '<p hidden id="bar">playing</p><script>go.onclick=()=>bar.hidden=false;' +
        'addEventListener("DOMContentLoaded",()=>{const read=window.readState,draw=Math.random();' +
        'window.readState=()=>({...read(),draw,seed:window.__GAMEEVOLVE_SEED__ || ""})})</script>',
    )
    await writeFile(join(input.site, 'game.css'), '#bar {background: white}')
    const experiment = {
      tool: 'experiment',
      title: goal,
      brief: goal,
      files: ['game.css'],
      reuse: [],
      scenes: [],
      criteria: { visual: true, targets: [] },
    }
    const edits = [{ path: 'game.css', before: 'white', after: 'blue' }]
    let count = 0
    const ask: Ask = async (schema, _, data) => {
      const d = data as Record<string, any>
      switch (++count) {
        case 1:
          return schema.parse({ reason: goal, actions: [experiment] })
        case 2:
          return schema.parse({
            reason: goal,
            action: { tool: 'trial', title: goal, hypothesis: goal, edits, refinement: '' },
          })
        case 3:
          assert.equal(d.history[0].gate, 'visual')
          return schema.parse({ reason: goal, action: { tool: 'replan', title: goal, gap: '尚未点击开局' } })
        case 4:
          return schema.parse({
            reason: goal,
            actions: [
              {
                ...experiment,
                scenes: [
                  {
                    id: '新路线',
                    state: 'readState',
                    seed: 'player-seed',
                    steps: [{ id: '开局', click: '#go', delay: 30 }],
                  },
                ],
              },
            ],
          })
        default:
          throw Error('不应重新生成上次的改动')
      }
    }
    const model = new PiModel({ skillsRoot: 'absent' }, ask)
    const status = await execute(
      { ...input, goal, edit: ['game.css'], state: 'readState' },
      {
        model,
        planner: model.planner,
        visualReview: 'preview',
        signal: AbortSignal.timeout(60000),
        log() {},
        report: async () => {},
      },
    )
    const result = await summary(input.output)
    assert.equal(status, 'passed', result.reason)
    assert.equal(count, 4)
    assert.equal(result.best, 2)
    assert.equal(result.rounds[0].captures[1].scenario, '新路线')
    const run = JSON.parse(await readFile(join(input.output, 'run.json'), 'utf8'))
    const recipe = JSON.parse(await readFile(join(input.output, 'project.json'), 'utf8'))
    assert.equal(run.pairedRandom, true)
    assert.equal(recipe.scenarios[0].seed, undefined)
    assert.equal(recipe.scenarios[1].seed, 'player-seed')
    const final = run.rounds[2].captures
    assert.match(final[0].frames[0].state.seed, /^visual-v1-/)
    assert.equal(final[0].frames[0].state.draw, run.rounds[0].captures[0].frames[0].state.draw)
    assert.equal(final[1].frames[0].state.seed, 'player-seed')
    assert.deepEqual(result.rounds[2].previewFrame, { scene: 1, step: 0 })
    const before = await framePath(input.output, 0, 1, 0)
    const after = await framePath(input.output, 2, 1, 0)
    assert.equal(before, join(input.output, 'evidence', 'stage-2-repeat', '1', '01.png'))
    assert.notDeepEqual(await readFile(before), await readFile(after))
    await assert.rejects(framePath(input.output, 1, 1, 0))
    // A corrupt repeat may not redirect a screenshot lookup outside this stage.
    const check = join(input.output, 'evidence', 'stage-2-repeat', 'check.json')
    const repeat = JSON.parse(await readFile(check, 'utf8'))
    repeat.captures[1].frames[0].image = 'evidence/round-0/0/01.png'
    await writeFile(check, JSON.stringify(repeat))
    assert.equal((await summary(input.output)).rounds[0].captures.length, 1)
    await assert.rejects(framePath(input.output, 0, 1, 0))
  },
)

test(
  'Chrome：补齐旧路线的同一数值目标后，重测原改动，不额外请求模型重写',
  { skip: !process.env.GAMEEVOLVE_BROWSER },
  async (t) => {
    const input = await game(t)
    const goal = '每次前进改为 18，等级不变'
    const observed: string[] = []
    const edits = [{ path: 'config.ts', before: 'number=10', after: 'number=18' }]
    const scene = (id: string) => ({ id, state: 'readState', steps: [{ id: '走', click: '#go', delay: 20 }] })
    const target = (scenario: string) => ({
      scenario,
      step: '走',
      metric: 'state',
      key: 'distance',
      op: 'eq',
      value: 18,
    })
    const experiment = {
      tool: 'experiment',
      title: goal,
      brief: goal,
      files: ['config.ts'],
      reuse: [],
      scenes: [scene('旧路线'), scene('新路线')],
      criteria: { visual: false, targets: [target('新路线')] },
    }
    let calls = 0
    const ask: Ask = async (schema, _, data) => {
      const d = data as Record<string, any>
      switch (++calls) {
        case 1:
          return schema.parse({ reason: goal, actions: [experiment] })
        case 2:
          return schema.parse({
            reason: goal,
            action: { tool: 'trial', title: goal, hypothesis: goal, edits, refinement: '' },
          })
        case 3:
          assert.deepEqual(d.history[0].repair.stateConflicts, [
            { scenario: '旧路线', step: '走', keys: ['distance'] },
          ])
          assert.match(d.files['config.ts'], /10$/)
          return schema.parse({
            reason: goal,
            action: { tool: 'replan', title: goal, gap: '旧路线也要走 18' },
          })
        case 4:
          assert.deepEqual(d.retainedCriteria.targets, [target('新路线')])
          return schema.parse({
            reason: goal,
            actions: [
              { ...experiment, scenes: [], criteria: { visual: false, targets: [target('旧路线')] } },
            ],
          })
        default:
          throw Error('不应再次请求模型')
      }
    }
    const model = new PiModel({ skillsRoot: 'absent' }, ask)
    const status = await execute(
      { ...input, goal, state: 'readState' },
      {
        model,
        planner: model.planner,
        signal: AbortSignal.timeout(60000),
        progress: (event) => {
          if (event?.phase === 'replay' && event.version === 'candidate' && event.repeat) {
            observed.push(event.completed + '/' + event.total)
          }
        },
        log() {},
        report: async () => {},
      },
    )
    const run = JSON.parse(await readFile(join(input.output, 'run.json'), 'utf8'))
    assert.equal(status, 'passed', run.reason)
    assert.equal(calls, 4)
    assert.deepEqual(observed, ['0/3', '1/3', '2/3', '3/3'])
    assert.equal(run.rounds[1].gate, 'replay')
    assert.equal(run.rounds[2].decision, 'accepted')
    assert.deepEqual(run.rounds[2].edits, edits)
    const repeat = JSON.parse(
      await readFile(join(input.output, 'evidence', 'round-2-repeat', 'check.json'), 'utf8'),
    )
    assert.deepEqual(repeat.errors, [])
    for (const c of repeat.captures.slice(1)) assert.deepEqual(c.frames[0].state, { distance: 18, level: 1 })
    assert.match(await readFile(join(input.site, 'config.ts'), 'utf8'), /10$/)
  },
)

test(
  '前阶段的视觉和数值是保护条件，不是下一阶段的修改权限或重绘要求',
  {
    skip: !process.env.GAMEEVOLVE_BROWSER,
  },
  async (t) => {
    const input = await game(t)
    const signal = AbortSignal.timeout(60000)
    const controller = new Controller(signal, () => {})
    let attempts = 0,
      plans = 0,
      reviews = 0
    const scene = { id: '移动', state: 'readState', steps: [{ id: '走', click: '#go' }] }
    const first = { id: '看', title: '检查原版显示与步长' }
    const next = { id: '改', title: '提升等级', after: [first.id] }
    const ask: Ask = async (schema, _, data) => {
      const d = data as Record<string, any>
      if (!d.files) {
        const initial = ++plans === 1
        const current = initial ? first : next
        return schema.parse({
          reason: '分开判断画面和数值',
          agenda: initial ? [first, next] : undefined,
          actions: [
            {
              tool: 'experiment',
              title: current.title,
              goalId: current.id,
              brief: current.title,
              scenes: initial ? [scene] : [],
              reuse: [],
              files: ['main.ts', 'config.ts'],
              criteria: {
                visual: initial,
                targets: [
                  initial
                    ? {
                        metric: 'state',
                        key: 'distance',
                        op: 'between',
                        value: 10,
                        upper: 15,
                        scenario: '移动',
                        step: '走',
                      }
                    : { metric: 'state', key: 'level', op: 'eq', value: 2, scenario: '*', step: '*' },
                ],
              },
            },
          ],
        })
      }
      assert.equal(d.criteria.visual, false)
      assert.equal(d.retainedCriteria.visual, true)
      assert.equal(d.retainedCriteria.targets.length, 2)
      const edits = [{ path: 'main.ts', before: 'level:1', after: 'level:2' }]
      if (++attempts === 1) edits.push({ path: 'config.ts', before: '=10', after: '=11' })
      else assert.equal(d.history[0].gate, 'replay')
      return schema.parse({
        reason: '核实状态',
        action: {
          tool: 'trial',
          title: '验证等级',
          hypothesis: '等级改变，但画面不必改变',
          refinement: '',
          edits,
        },
      })
    }
    const model = new PiModel({ skillsRoot: 'absent' }, ask)
    model.review = async () => {
      reviews++
    }
    const status = await execute(
      { ...input, goal: '先核实默认值，再改等级', state: 'readState' },
      { controller, model, planner: model.planner, signal, log() {}, report: async () => {} },
    )
    const result = JSON.parse(await readFile(join(input.output, 'run.json'), 'utf8'))
    assert.equal(status, 'passed', result.reason)
    assert.equal(reviews, 2)
    assert.equal(attempts, 2)
    assert.equal(result.rounds[1].gate, 'replay')
    assert.equal(result.rounds[2].decision, 'accepted')
    assert.equal(controller.current.unfinished, undefined)
    assert.deepEqual(result.board.done, ['看', '改'])
    assert.match(await readFile(join(input.output, 'play', 'config.ts'), 'utf8'), /10$/)
  },
)
