import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { applyPatch } from 'diff'
import { TaskSchema } from '../src/engine.js'
import { execute, ProjectSchema, type Evidence, type Model, type Options } from '../src/core/index.js'
import { patch, retainedPatch } from '../src/core/edits.js'
import { contrast, decide, evaluate, verifyRepeat } from '../src/core/review.js'
import { trialEvents, recall, experienceSchema } from '../src/agent/experience.js'
import { CriteriaSchema, measurements, validateCriteria } from '../src/core/criteria.js'
import { summarizeQuality } from '../src/core/quality.js'
import { Session } from '../src/core/session.js'
import { ArtDirector } from '../src/core/art.js'
import { Browser, type Capture } from '../src/browser/index.js'
import { archiveDigest, branchRun } from '../src/desktop/fork.js'
import type { Job } from '../src/desktop/shared.js'
import { copyReference, Workspace } from '../src/core/workspace.js'

const css =
  ':root{--text: #777777; --size:12px}\r\nbutton{color:var(--text);background:#ffffff;font-size:var(--size)}'
const project = ProjectSchema.parse({
  name: '实机检查',
  goal: '可读性',
  editable: ['ui.css'],
  style: { name: '墨', rules: ['黑字'], brief: '灰阶', palette: { 前景: '#111111' } },
  scenarios: [
    {
      id: '小屏',
      width: 500,
      height: 300,
      state: 'readState',
      steps: [{ id: '操作', click: 'button', probes: { 字: 'button' }, expect: { n: 1 }, text: { 字: '1' } }],
    },
  ],
  checks: [{ probe: '字', color_token: '--text', font_token: '--size', min_font: 14, contrast: 5 }],
})

async function sandbox(t: TestContext) {
  const dir = join(await realpath(tmpdir()), 'codex-' + randomUUID())
  const site = join(dir, 'site')
  await mkdir(site, { recursive: true })
  t.after(async () => {
    assert.equal(await realpath(dir), dir)
    assert.ok(
      (await readdir(dir)).every((name) => ['site', 'out', 'config.json', 'redirect', 'next'].includes(name)),
    )
    await rm(dir, { recursive: true, maxRetries: 3 })
  })
  await writeFile(join(site, 'ui.css'), css)
  await writeFile(join(site, '.env'), 'private')
  const config = join(dir, 'config.json'),
    output = join(dir, 'out')
  await writeFile(config, JSON.stringify(project))
  return { dir, site, config, output }
}

test('schema rejects unknown probes and state assertions without a state hook', () => {
  assert.throws(() => ProjectSchema.parse({ ...project, checks: [{ probe: 'missing' }] }))
  assert.throws(() =>
    ProjectSchema.parse({ ...project, scenarios: [{ ...project.scenarios[0], state: null }] }),
  )
  assert.throws(() => ProjectSchema.parse({ ...project, checks: [...project.checks, ...project.checks] }))
})

test('task defaults are optional and invalid performance, retry and art guidance values are rejected', () => {
  const task = { site: 'site', mode: 'pi' }
  assert.deepEqual(TaskSchema.parse(task), task)
  assert.doesNotThrow(() =>
    TaskSchema.parse({
      ...task,
      patience: 10,
      maxP95Ms: 21.5,
      muted: false,
      reducedMotion: true,
      artGuide: '沿用墨线',
      smallScreen: false,
      uiSkill: false,
      feedbackSkill: false,
    }),
  )
  for (const invalid of [
    { patience: 0 },
    { patience: 11 },
    { patience: 1.5 },
    { maxP95Ms: 0 },
    { artGuide: '字'.repeat(2001) },
  ]) {
    assert.throws(() => TaskSchema.parse({ ...task, ...invalid }))
  }
})

test('edits are unique, non-overlapping and relative to a single version', () => {
  const files = { 'ui.css': 'aaa.bcc.dd' }
  const edit = { path: 'ui.css', before: 'bcc', after: 'cc' }
  const second = { ...edit, before: 'dd', after: 'dd2' }
  assert.equal(patch(files, [edit, second])['ui.css'], 'aaa.cc.dd2')
  for (const invalid of [
    { before: 'aa' },
    { before: 'x' },
    { path: '../ui.css' },
    { path: 'toString' },
    { before: 'cc' },
  ]) {
    assert.throws(() => patch(files, [edit, { ...edit, ...invalid }]))
  }
  const diff = retainedPatch(files, patch(files, [edit]))
  assert.equal(applyPatch(files['ui.css'], diff), 'aaa.cc.dd')
})

test('output, references and editable paths cannot escape or alias source', async (t) => {
  const { dir, site, output, config } = await sandbox(t)
  await assert.rejects(Workspace.create(site, join(site, 'new')))
  await assert.rejects(Workspace.create(site, output, ['../site/ui.css']))
  await assert.rejects(Workspace.create(site, output, ['.env']))
  const redirect = join(dir, 'redirect')
  await symlink(site, redirect, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(Workspace.create(site, join(redirect, 'nested', 'new')))
  await assert.rejects(copyReference(config, '../image.png', output))
  await assert.rejects(copyReference(config, 'redirect/image.png', output))
})

test('a cancelled, rejected or failed trial leaves source and best build unchanged', async (t) => {
  const { site, output } = await sandbox(t)
  const controller = new AbortController()
  const ws = await Workspace.create(site, output, undefined, undefined, controller.signal)
  await ws.snapshot()
  assert.deepEqual(await readdir(ws.root), ['ui.css'])
  assert.match(ws.digest, /^[a-f0-9]{64}$/)
  await assert.rejects(Workspace.create(site, output))
  const edit = { path: 'ui.css', before: '#777777', after: '#000000' }
  let staged = ''
  await ws.trial([edit], async (root) => {
    staged = root
    return false
  })
  await assert.rejects(realpath(staged))
  await assert.rejects(
    ws.trial([edit], async () => {
      throw new Error('unexpected')
    }),
  )
  await assert.rejects(
    ws.trial([edit], async () => {
      controller.abort()
      return true
    }),
    { name: 'AbortError' },
  )
  assert.equal((await ws.read())['ui.css'], css)
  assert.equal(await readFile(join(site, 'ui.css'), 'utf8'), css)
})

function initialEvidence() {
  return evaluate(project, [
    {
      scenario: '小屏',
      errors: [],
      video: null,
      timing_ms: 10,
      duration_ms: 20,
      frames: [
        {
          step: '操作',
          image: '1.png',
          time_ms: 2,
          state: { n: 1 },
          probes: {
            字: {
              color: '#777777',
              background: '#ffffff',
              visible: true,
              clipped: false,
              occluded: false,
              font_size: 12,
              text: '1',
              width: 80,
              height: 40,
              x: 20,
              y: 30,
            },
          },
        },
      ],
    },
  ])
}

test('验收只放行明确的场景目标，重复回放也要稳定', () => {
  const before = initialEvidence()
  before.captures[0].frames[0].world = { scene: 'Menu', nodes: [], truncated: false }
  const copy = structuredClone(before.captures)
  copy[0].frames[0].world!.scene = 'Game'
  const criteria = CriteriaSchema.parse({
    visual: false,
    targets: [{ scenario: '小屏', step: '操作', metric: 'scene', key: '*', op: 'eq', value: 'Game' }],
  })
  assert.match(evaluate(project, copy, before).errors.join(), /活动场景/)
  const valid = evaluate(project, copy, before, criteria)
  assert.deepEqual(valid.errors, [])
  assert.match(verifyRepeat(before, valid).join(), /活动场景/)
})

test('同条件趋势只计明确终局，改视口重新分组，不从零生命猜输赢', () => {
  const before = initialEvidence()
  const after = structuredClone(before)
  before.captures[0].frames[0].state = { hp: 0, dead: true, 'EnemyState.lost': true }
  after.captures[0].frames[0].state = { gameOver: true, won: true }
  const score = summarizeQuality({ engine: 'web' }, project, undefined, before, after)!
  assert.equal(score.before.losses, 0)
  assert.equal(score.retained.wins, 1)
  assert.equal(score.retained.p95, undefined)
  after.captures[0].timing_span_ms = 1300
  after.captures[0].timing_samples = 100
  assert.equal(summarizeQuality({ engine: 'web' }, project, undefined, before, after)?.retained.p95, 10)
  const next = structuredClone(project)
  next.scenarios[0].width++
  assert.notEqual(summarizeQuality({ engine: 'web' }, next, undefined, before, after)?.profile, score.profile)
  after.errors.push('invalid')
  assert.equal(summarizeQuality({ engine: 'web' }, project, undefined, before, after), undefined)
})
test('跨项目归纳只存类别，区分解决、无效与退步，跳过异常并按当前目标召回', () => {
  const best = initialEvidence()
  const edit = [{ path: 'project-id/ui.css', before: '--secret:12px', after: '--secret:15px' }]
  const next = structuredClone(best.captures)
  next[0].frames[0].probes.字.font_size = 15
  const fixed = evaluate(project, next, best)
  const learned = trialEvents('web', edit, best, fixed, true)
  assert.deepEqual(learned, [{ engine: 'web', topic: 'type', result: 'verified', method: 'token' }])
  assert.equal(recall(learned, 'unity', ['font']).length, 1)
  assert.equal(recall(learned, 'web', ['state']).length, 0)
  assert.ok(!experienceSchema.safeParse([{ ...learned[0], source: 'project-id' }]).success)
  assert.ok(trialEvents('web', edit, best, best, false).every((e) => e.result === 'missed'))
  assert.ok(trialEvents('web', edit, fixed, best, false).some((e) => e.result === 'regressed'))
  assert.deepEqual(trialEvents('web', edit, best, { ...fixed, errors: ['abort'] }, false), [])
})

test('state drift, worsening measurements and visual ties each veto acceptance', () => {
  assert.equal(contrast('#ffffff', '#000000'), 21)
  const best = initialEvidence()
  assert.equal(best.issues.length, 2)
  const next = structuredClone(best.captures)
  next[0].frames[0].probes.字.font_size = 15
  const compare = () => evaluate(project, next, best)
  assert.equal(decide(best, compare()).keep, true)
  assert.equal(decide(best, compare(), true).keep, false)
  next[0].frames[0].state.n = 2
  assert.equal(decide(best, compare()).keep, false)
  next[0].frames[0].state.n = 1
  next[0].frames[0].probes.字.color = '#cccccc'
  assert.equal(decide(best, compare()).keep, false)
})

const browser = process.env.GAMEEVOLVE_BROWSER as Options['browser']
const optional = { skip: !browser && '设置 GAMEEVOLVE_BROWSER=chrome 运行实机集成验证' }
const deps = { log() {}, async report() {} }
const html =
  '<link rel="stylesheet" href="ui.css"><button onclick="this.textContent=++n">0</button>' +
  '<script>let n=0;window.readState=()=>({n})</script>'

test('多开局验收只放开目标范围，保留未授权状态、既有断言和复测一致性', () => {
  const target = {
    scenario: '*',
    step: '完成',
    metric: 'state',
    key: 'score',
    op: 'between',
    value: 10,
    upper: 15,
  }
  const criteria = CriteriaSchema.parse({ visual: false, targets: [target] })
  const contract = ProjectSchema.parse({
    ...project,
    checks: [],
    scenarios: ['开始一', '开始二'].map((id) => ({
      id,
      width: 500,
      height: 300,
      state: 'readState',
      steps: [{ id: '完成', expect: { active: true } }],
    })),
  })
  validateCriteria(criteria, contract)
  assert.throws(() =>
    CriteriaSchema.parse({ ...criteria, targets: [{ ...target, op: 'gte', upper: undefined }] }),
  )
  assert.throws(() =>
    validateCriteria({ ...criteria, targets: [...criteria.targets, ...criteria.targets] }, contract),
  )
  assert.throws(() =>
    validateCriteria({ ...criteria, targets: [{ ...criteria.targets[0], key: 'active' }] }, contract),
  )
  const samples = (scores: number[], active = true): Capture[] =>
    contract.scenarios.map(({ id }, i) => ({
      scenario: id,
      errors: [],
      timing_ms: 14,
      duration_ms: 50,
      video: null,
      frames: [
        { step: '完成', state: { active, score: scores[i] }, probes: {}, image: '01.png', time_ms: 40 },
      ],
    }))
  const original = evaluate(contract, samples([1, 2]), undefined, criteria)
  const assess = (scores: number[], active = true) =>
    evaluate(contract, samples(scores, active), original, criteria)
  const improved = assess([10, 14])
  assert.equal(decide(original, improved).keep, true)
  assert.deepEqual(measurements(criteria, improved.captures), [
    { metric: 'state', key: 'score', step: '完成', count: 2, passed: 2, min: 10, max: 14, mean: 12 },
  ])
  assert.equal(decide(original, assess([10, 16])).keep, false)
  assert.equal(decide(original, assess([10, 14], false)).keep, false)
  assert.deepEqual(assess([10, 16], false).stateConflicts, [
    { scenario: '开始一', step: '完成', keys: ['active'] },
    { scenario: '开始二', step: '完成', keys: ['active', 'score'] },
  ])
  assert.ok(verifyRepeat(improved, assess([10, 11])).length)
  assert.ok(evaluate(contract, improved.captures, original).errors.length)
  const perf = CriteriaSchema.parse({
    visual: false,
    targets: [{ scenario: '*', step: '*', metric: 'p95', key: '*', op: 'lte', value: 12 }],
  })
  const baseline = evaluate(contract, samples([1, 2]), undefined, perf)
  const changed = samples([1, 2])
  changed[0].timing_ms = 16
  assert.deepEqual(verifyRepeat(baseline, evaluate(contract, changed, baseline, perf)), [])
  changed[0].timing_ms = 11
  assert.ok(verifyRepeat(baseline, evaluate(contract, changed, baseline, perf)).length)
})

test('非视觉实测可采纳不改变像素的逻辑改动，独立原型保留可复证而不覆盖主线', optional, async (t) => {
  const { site, output, dir } = await sandbox(t)
  const markup =
    '<button id="move" onclick="move(1)">走</button><script>let x=0;function move(n){x+=n}window.readState=()=>({x,active:true})</script>'
  await writeFile(join(site, 'index.html'), markup)
  const recipe = ProjectSchema.parse({
    ...project,
    checks: [],
    editable: ['index.html'],
    max_rounds: 2,
    patience: 1,
    scenarios: [
      {
        id: '开局',
        width: 500,
        height: 300,
        state: 'readState',
        steps: [{ id: '走', click: '#move', expect: { active: true } }],
      },
    ],
  })
  const criteria = CriteriaSchema.parse({
    visual: false,
    targets: [{ scenario: '开局', step: '走', metric: 'state', key: 'x', op: 'between', value: 2, upper: 3 }],
  })
  const ws = await Workspace.create(site, output, recipe.editable)
  await ws.snapshot()
  let calls = 0
  const model: Model = {
    async direct() {
      throw Error('不应重定稿')
    },
    async review() {
      throw Error('不应进行美术盲评')
    },
    async propose(_, __, best, files) {
      assert.equal(files['index.html'], markup)
      assert.equal(best.issues[0].kind, 'target:state')
      calls++
      return {
        prototype: calls === 1,
        hypothesis: '步长',
        refinement: '不要写进风格卡',
        edits: [{ path: 'index.html', before: 'move(1)', after: 'move(' + (calls + 1) + ')' }],
      }
    },
  }
  const steps: string[] = []
  const hooks = {
    ...deps,
    model,
    criteria,
    async boundary(stage: string) {
      const contents = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
      steps.push(stage + ':' + contents.best)
    },
  }
  const player = new Browser(browser, false, undefined, true)
  const art = new ArtDirector(hooks, ws, player, false)
  try {
    const result = await new Session(recipe, ws, await ws.read(), player, hooks, Infinity, false, art).run()
    assert.equal(result, 'passed')
  } finally {
    await player.close()
  }
  assert.deepEqual(steps, ['准备提案:0', '本轮验收:0', '准备提案:0', '本轮验收:2'])
  const run = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
  assert.equal(run.rounds[1].prototype, true)
  assert.equal(run.measured.retained[0].mean, 3)
  assert.deepEqual(run.style.refinements, [])
  const source: Job = {
    id: randomUUID(),
    started: Date.now(),
    task: { site, mode: 'pi', browser, edit: recipe.editable },
    logs: [],
    output,
    archiveDigest: await archiveDigest(output),
    status: 'passed',
  }
  const branch = join(dir, 'next')
  await branchRun(source, 1)(source.task, branch, process.cwd(), new AbortController().signal, () => {})
  assert.match(await readFile(join(branch, 'play', 'index.html'), 'utf8'), /move\(2\)/)
  assert.match((await ws.read())['index.html'], /move\(3\)/)
  assert.equal(await readFile(join(site, 'index.html'), 'utf8'), markup)
})

test('已定型大改复用原方向、快照与长期偏好；单次反馈不写入下一版', optional, async (t) => {
  const { dir, site, config, output } = await sandbox(t)
  await writeFile(join(site, 'index.html'), html)
  let checks = 0
  const model: Model = {
    async configure() {
      return { visualScope: 'large', values: {}, instructions: [] }
    },
    async review(recipe) {
      checks++
      assert.equal(recipe.style.name, '墨')
      assert.ok(recipe.style.refinements.includes('玩家反馈：这次只调整按钮，我喜欢这次的阴影；以后保留圆角'))
    },
    async propose() {
      return { hypothesis: '维持原版', edits: [], refinement: '' }
    },
    async concept() {
      throw Error('不应重画')
    },
    async direct() {
      throw Error('不应重新规划')
    },
  }
  let frozen: { digest: string; seed?: string } | undefined
  const result = await execute(
    {
      mode: 'pi',
      site,
      output,
      config,
      browser,
      video: false,
      design: 'keep',
      preferences: '避开高光',
      feedback: '这次只调整按钮，我喜欢这次的阴影；以后保留圆角',
    },
    {
      ...deps,
      model,
      imageMode: 'auto',
      freezeSite: true,
      frozen: (value) => {
        frozen = value
      },
    },
  )
  assert.equal(result, 'partial')
  assert.equal(checks, 1)
  const saved = ProjectSchema.parse(JSON.parse(await readFile(join(output, 'project.json'), 'utf8')))
  assert.deepEqual(saved.style.refinements, ['长期偏好：避开高光\n以后保留圆角'])
  assert.equal(saved.notebook?.locked, true)
  assert.equal(await readFile(join(output, 'input', 'index.html'), 'utf8'), html)
  assert.ok(frozen?.seed)
  await writeFile(join(site, 'ui.css'), 'body {color:black}')
  await assert.rejects(
    execute(
      { mode: 'pi', site, output: join(dir, 'next'), config, browser, video: false },
      { ...deps, model, expectedInput: frozen.digest, frozen: () => {} },
    ),
    /已变化/,
  )
})

test('中改不被零缺陷的旧首屏挡住，保留原断言并复测真实菜单路径', optional, async (t) => {
  const { site, output, config, dir } = await sandbox(t)
  await writeFile(
    join(site, 'index.html'),
    '<link rel="stylesheet" href="ui.css"><button id="play" onclick="this.hidden=true;document.querySelector(\'#next\').hidden=false">Play</button><button hidden id="next">Back</button>',
  )
  const recipe = ProjectSchema.parse({
    ...project,
    checks: [{ probe: '入口', min_target: 16 }],
    scenarios: [
      {
        id: '主菜单',
        width: 600,
        height: 480,
        steps: [
          { id: '观察', probes: { 入口: '#play' } },
          { id: '聚焦', key: 'Tab' },
        ],
      },
    ],
  })
  await writeFile(config, JSON.stringify(recipe))
  const model: Model = {
    async configure() {
      return { visualScope: 'balanced', values: {}, instructions: [] }
    },
    async direct() {
      throw Error('中改不重置原始规划')
    },
    async propose(p, _out, best) {
      assert.equal(best.issues.length, 0)
      assert.deepEqual(p.scenarios[0], recipe.scenarios[0])
      assert.deepEqual(p.checks, recipe.checks)
      assert.equal(p.scenarios[1].steps[0].click, '#play')
      return {
        hypothesis: '突出局部操作区',
        refinement: '',
        edits: [{ path: 'ui.css', before: 'button{', after: 'button{margin:24px;padding:12px;' }],
      }
    },
    async review(_p, _out, e, best) {
      if (!best) return
      e.visual = {
        preference: 'candidate',
        judgments: ['A', 'B'].map((candidate_label) => ({
          candidate_label,
          offset: 0,
          votes: ['candidate', 'candidate', 'candidate'],
          findings_a: [],
          findings_b: [],
        })),
      }
    },
  }
  const run = { mode: 'pi' as const, site, config, browser, output, video: false, rounds: 1 }
  let measured = false
  await execute(
    { ...run, output: join(dir, 'next') },
    {
      ...deps,
      imageMode: 'off',
      model: {
        ...model,
        async propose(p) {
          measured = true
          assert.deepEqual(p.scenarios, recipe.scenarios)
          return { hypothesis: '不额外探索', refinement: '', edits: [] }
        },
      },
    },
  )
  assert.equal(measured, true)
  const status = await execute({ ...run, playMode: 'light' }, { ...deps, model, imageMode: 'off' })
  const result = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
  assert.equal(status, 'passed', result.reason)
  assert.equal(result.best, 1)
  assert.equal(result.rounds[1].captures[1].frames[0].interaction.controls.length, 1)
  assert.equal(await readFile(config, 'utf8'), JSON.stringify(recipe))
})

test('明确要求先通过示意图时，被拒后只出实机诊断', optional, async (t) => {
  const { site, output, config } = await sandbox(t)
  await writeFile(join(site, 'index.html'), html)
  const calls: string[] = []
  const model: Model = {
    async direct() {
      throw Error('must reuse config')
    },
    async concept(_project, dir, source) {
      assert.equal(dir, output)
      assert.equal(source, join(output, 'start.png'))
      assert.equal((await readFile(source)).toString('hex', 0, 8), '89504e470d0a1a0a')
      calls.push('concept')
      return null
    },
    async review() {
      calls.push('review')
    },
    async propose() {
      throw Error('unapproved concept cannot authorize editing')
    },
  }
  const result = await execute(
    { mode: 'pi', site, output, config, browser, video: false, feedback: '重新设计整个 UI' },
    { ...deps, imageMode: 'always', model },
  )
  assert.equal(result, 'partial')
  assert.deepEqual(calls, ['concept', 'review'])
  assert.match(JSON.parse(await readFile(join(output, 'run.json'), 'utf8')).reason, /示意图/)
  assert.equal(await readFile(join(output, 'changes.patch'), 'utf8'), '')
})

test('自动模式按需尝试示意图，但不因缺图停机；按实机修复后复测', optional, async (t) => {
  const { site, output, config } = await sandbox(t)
  await writeFile(join(site, 'index.html'), html)
  const model: Model = {
    async direct() {
      throw Error('配置应沿用')
    },
    async concept() {
      return null
    },
    async review(_recipe, _dir, evidence, best) {
      if (best) evidence.visual.preference = 'candidate'
    },
    async propose(recipe) {
      assert.equal(recipe.style.reference, null)
      assert.equal(recipe.patience, 3)
      return {
        hypothesis: '修复可读性',
        refinement: '',
        edits: [{ path: 'ui.css', before: '#777777; --size:12px', after: '#111111; --size:16px' }],
      }
    },
  }
  const logs: string[] = []
  const specification = JSON.parse(await readFile(config, 'utf8'))
  specification.style.concept = { needed: true, reason: '设计方向要求' }
  await writeFile(config, JSON.stringify(specification))
  const status = await execute(
    {
      mode: 'pi',
      site,
      output,
      config,
      browser,
      video: false,
      feedback: '生成示意图并改进 UI',
      stopAfter: 3,
    },
    {
      ...deps,
      imageMode: 'auto',
      model,
      log(line) {
        logs.push(line)
      },
    },
  )
  assert.equal(status, 'passed')
  assert.match(logs.join('\n'), /改用实机/)
  assert.match(await readFile(join(output, 'changes.patch'), 'utf8'), /16px/)
  assert.equal(await readFile(join(site, 'ui.css'), 'utf8'), css)
})

test('途中引导丢弃尚未写入的旧提案，重新独立评审，仍只消耗一轮试改', optional, async (t) => {
  const { site, output, config } = await sandbox(t)
  await writeFile(join(site, 'index.html'), html)
  const inbox: string[] = []
  const calls: string[] = []
  const message = '保留字号，只改对比度'
  const model: Model = {
    async direct() {
      throw Error('must reuse config')
    },
    async review(recipe, _, candidate, best) {
      calls.push(best ? 'verify' : recipe.style.refinements.length ? 'review-guided' : 'review')
      if (best) candidate.visual.preference = 'candidate'
    },
    async propose(recipe) {
      if (!recipe.style.refinements.length) {
        calls.push('old')
        inbox.push(message)
        return {
          hypothesis: '旧方向',
          refinement: '',
          edits: [{ path: 'ui.css', before: '12px', after: '16px' }],
        }
      }
      calls.push('new')
      assert.deepEqual(recipe.style.refinements, ['玩家反馈：' + message])
      return {
        hypothesis: '新方向',
        refinement: '',
        edits: [{ path: 'ui.css', before: '#777777', after: '#111111' }],
      }
    },
  }
  await execute(
    { mode: 'pi', site, output, config, browser, video: false, rounds: 1 },
    { ...deps, imageMode: 'auto', model, steer: () => inbox.splice(0) },
  )
  assert.deepEqual(calls, ['review', 'old', 'review-guided', 'new', 'verify'])
  const run = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
  assert.equal(run.rounds.length, 2)
  assert.equal(run.best, 1)
  assert.deepEqual(run.changes.files, [{ path: 'ui.css', added: 1, removed: 1 }])
  assert.equal(await readFile(join(output, 'play', 'ui.css'), 'utf8'), css.replace('#777777', '#111111'))
})

test('无需配置的本地检查只回放；指出过小按钮并保留可复用配置', optional, async (t) => {
  const { site, output } = await sandbox(t)
  const markup =
    '<!doctype html><meta charset="utf-8"><button style="height:32px;width:120px">开始探索</button>'
  await writeFile(join(site, 'index.html'), markup)
  let reply = ''
  const status = await execute(
    { mode: 'local', site, output, browser, rounds: 5, video: false },
    {
      ...deps,
      outcome: (text) => {
        reply = text
      },
    },
  )
  assert.equal(status, 'partial')
  assert.match(reply, /开始探索.*32.*36/)
  assert.equal(reply.match(/开始探索/g)?.length, 1)
  const generated = ProjectSchema.parse(JSON.parse(await readFile(join(output, 'project.json'), 'utf8')))
  assert.equal(generated.max_rounds, 0)
  assert.equal(await readFile(join(site, 'index.html'), 'utf8'), markup)
  assert.equal(await readFile(join(site, 'ui.css'), 'utf8'), css)
})

test('init stores the selected defaults and config replay never replaces them', optional, async (t) => {
  const { site, output, dir } = await sandbox(t)
  await writeFile(join(site, 'index.html'), html)
  await execute(
    {
      mode: 'init',
      site,
      output,
      browser,
      patience: 4,
      rounds: 0,
      maxP95Ms: 3000,
      muted: false,
      reducedMotion: true,
    },
    deps,
  )
  const config = join(output, 'project.json')
  const draft = ProjectSchema.parse(JSON.parse(await readFile(config, 'utf8')))
  assert.equal(draft.patience, 4)
  assert.equal(draft.max_rounds, 0)
  assert.equal(draft.max_p95_ms, 3000)
  assert.equal(draft.scenarios[0].muted, false)
  assert.equal(draft.scenarios[0].reduced_motion, true)
  const next = join(dir, 'next')
  await execute(
    {
      mode: 'local',
      site,
      output: next,
      browser,
      config,
      video: false,
      patience: 8,
      maxP95Ms: 1,
      muted: true,
      reducedMotion: false,
    },
    deps,
  )
  const resumed = ProjectSchema.parse(JSON.parse(await readFile(join(next, 'project.json'), 'utf8')))
  assert.equal(resumed.patience, draft.patience)
  assert.equal(resumed.max_p95_ms, draft.max_p95_ms)
  assert.deepEqual(resumed.scenarios, draft.scenarios)
})

test('two offline repairs are verified, reproducible and resumable', optional, async (t) => {
  const { site, output, config } = await sandbox(t)
  await writeFile(join(site, 'index.html'), html)
  const opts: Options = { mode: 'local', site, output, config, browser, video: false, feedback: '避免反白' }
  assert.equal(await execute(opts, deps), 'passed')
  const report = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
  assert.equal(report.best, 2)
  assert.deepEqual(
    report.rounds.map((r: { decision: string }) => r.decision),
    ['baseline', 'accepted', 'accepted'],
  )
  assert.equal(report.initial_style.refinements.length, 1)
  assert.equal(report.style.refinements.length, 3)
  assert.equal(report.style.version, 3)
  assert.equal(await readFile(join(site, 'ui.css'), 'utf8'), css)
  const result = await readFile(join(output, 'play/ui.css'), 'utf8')
  assert.equal(applyPatch(css, await readFile(join(output, 'changes.patch'), 'utf8')), result)
  await realpath(join(output, 'evidence/round-2-repeat/check.json'))
  // Desktop continuation nests a new run next to the retained play/ directory.
  const next = join(output, '.gameevolve', 'new')
  assert.equal(
    await execute(
      { ...opts, site: join(output, 'play'), config: join(output, 'project.json'), output: next },
      deps,
    ),
    'passed',
  )
  assert.equal(await readFile(join(next, 'changes.patch'), 'utf8'), '')
  const resumed = JSON.parse(await readFile(join(next, 'project.json'), 'utf8'))
  assert.deepEqual(resumed.style, report.style)
})

test(
  'an unverified tie remains ineligible; a bounded failed draft is returned for repair',
  optional,
  async (t) => {
    const { site, output, config } = await sandbox(t)
    await writeFile(join(site, 'index.html'), html)
    const model: Model = {
      async direct() {
        return project
      },
      async review(_p, _o, e: Evidence) {
        e.visual.preference = 'tie'
      },
      async propose(_recipe, _output, _best, _files, history) {
        const edits = [{ path: 'ui.css', before: '12px', after: '15px' }]
        if (history.length > 1) assert.deepEqual((history.at(-1)?.repair as { edits: unknown }).edits, edits)
        return {
          hypothesis: '字号',
          refinement: '仅测试',
          edits,
        }
      },
    }
    assert.equal(
      await execute({ mode: 'pi', site, output, config, browser, video: false }, { ...deps, model }),
      'partial',
    )
    const run = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
    assert.equal(run.best, 0)
    assert.equal(run.rounds.length, 3)
    assert.match(run.rounds[1].reason, /对照/)
    assert.match(run.rounds[2].reason, /重复/)
    assert.deepEqual(run.style.refinements, [])
    assert.equal(await readFile(join(output, 'play/ui.css'), 'utf8'), css)
  },
)

test(
  'byte-identical proposals bypass subjective scoring and stay rejected after restart',
  optional,
  async (t) => {
    const { site, output, config, dir } = await sandbox(t)
    await writeFile(join(site, 'index.html'), html)
    let comparisons = 0
    const model: Model = {
      async direct() {
        return project
      },
      async propose() {
        return {
          hypothesis: '空白',
          refinement: '不可沿用',
          edits: [{ path: 'ui.css', before: '12px', after: '12px ' }],
        }
      },
      async review(_p, _o, e, best) {
        if (best) comparisons++
        e.visual.preference = 'candidate'
      },
    }
    const opts: Options = { mode: 'pi', site, output, config, browser, rounds: 1, video: false }
    assert.equal(await execute(opts, { ...deps, model }), 'partial')
    const saved = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
    assert.match(saved.rounds[1].reason, /完全一致/)
    const next = join(dir, 'next')
    await execute(
      { ...opts, config: join(output, 'project.json'), site: join(output, 'play'), output: next },
      { ...deps, model },
    )
    const restarted = JSON.parse(await readFile(join(next, 'run.json'), 'utf8'))
    assert.match(restarted.rounds[1].reason, /重复/)
    assert.equal(comparisons, 0)
  },
)

test(
  'the global deadline prevents starting new rounds and leaves a usable checkpoint',
  optional,
  async (t) => {
    const { site, output, config } = await sandbox(t)
    await writeFile(join(site, 'index.html'), html)
    assert.equal(
      await execute(
        { mode: 'local', site, output, config, browser, video: false, budgetMinutes: 1e-6 },
        deps,
      ),
      'partial',
    )
    const saved = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
    assert.match(saved.reason, /时间预算/)
    assert.equal(saved.rounds.length, 1)
    assert.equal(await readFile(join(output, 'play/ui.css'), 'utf8'), css)
  },
)

test(
  'visual-only loop carries approved style forward without revealing state or changing the rubric',
  optional,
  async (t) => {
    const { site, output, config } = await sandbox(t)
    await writeFile(join(site, 'index.html'), html)
    await writeFile(config, JSON.stringify({ ...project, checks: [] }))
    const authors: number[] = [],
      reviewers: number[] = []
    const model: Model = {
      async direct() {
        return project
      },
      async propose(recipe, _out, best) {
        const version = recipe.style.version!
        authors.push(version)
        assert.deepEqual(recipe.style.rules, ['黑字'])
        assert.deepEqual(
          recipe.style.refinements,
          version === 1 ? ['玩家反馈：保留留白'] : ['玩家反馈：保留留白', '加深墨色'],
        )
        assert.ok(best.issues.every((i) => i.kind === 'visual'))
        recipe.style.rules = [] // A proposal must not be able to alter later review criteria.
        recipe.scenarios[0].steps[0].expect = { n: 99 }
        const [before, after] = version === 1 ? ['#777777', '#111111'] : ['12px', '15px']
        return {
          hypothesis: '统一风格',
          refinement: version === 1 ? '加深墨色' : '统一字号',
          edits: [{ path: 'ui.css', before, after }],
        }
      },
      async review(recipe, _out, evidence, best) {
        reviewers.push(recipe.style.version!)
        assert.deepEqual(recipe.style.rules, ['黑字'])
        assert.deepEqual(recipe.scenarios[0].steps[0].expect, { n: 1 })
        assert.deepEqual(evidence.captures[0].frames[0].state, {})
        assert.equal(best?.issues.length ?? 0, 0)
        assert.equal(recipe.memory, undefined)
        evidence.visual.preference = best ? 'candidate' : 'tie'
        for (const probe of ['色彩', '层级'].slice(reviewers.length - 1)) {
          evidence.issues.push({
            kind: 'visual',
            scenario: '小屏',
            step: '操作',
            probe,
            message: probe,
            actual: '冲突',
            target: '统一',
          })
        }
      },
    }
    const status = await execute(
      { mode: 'pi', site, output, config, browser, video: false, feedback: '保留留白' },
      { ...deps, model },
    )
    assert.equal(status, 'passed')
    assert.deepEqual(authors, [1, 2])
    assert.deepEqual(reviewers, [1, 1, 2])
    const saved = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
    assert.deepEqual(saved.style.refinements, ['玩家反馈：保留留白', '加深墨色', '统一字号'])
    assert.equal(saved.style.version, 3)
    assert.deepEqual(saved.rounds[2].captures[0].frames[0].state, { n: 1 })
  },
)

test(
  'a fresh Pi plan can attach a design before review; continuation reuses it without generation',
  optional,
  async (t) => {
    const { site, output, dir } = await sandbox(t)
    await writeFile(join(site, 'index.html'), html)
    const stages: string[] = []
    const model: Model = {
      async direct(view) {
        stages.push('plan')
        assert.equal(view.reduced_motion, true)
        assert.equal(view.muted, false)
        return project
      },
      async concept(recipe, folder, shot) {
        stages.push('concept')
        assert.equal(shot, join(output, 'start.png'))
        assert.equal(folder, output)
        assert.equal(recipe.style.reference, null)
        assert.equal(recipe.patience, 6)
        assert.equal(recipe.max_p95_ms, 3000)
        // The stub copies an actual PNG solely to exercise the adapter; no image API is called.
        await copyFile(shot, join(folder, 'concept.png'))
        return 'concept.png'
      },
      async review(recipe) {
        stages.push('review:' + recipe.style.reference)
      },
      async propose(recipe) {
        stages.push('edit:' + recipe.style.reference)
        return { hypothesis: 'stop', refinement: '', edits: [] }
      },
    }
    const opts: Options = {
      mode: 'pi',
      site,
      output,
      goal: '可读性',
      browser,
      video: false,
      patience: 6,
      maxP95Ms: 3000,
      reducedMotion: true,
      muted: false,
    }
    await execute(opts, { ...deps, model })
    const config = join(output, 'project.json')
    assert.equal(JSON.parse(await readFile(config, 'utf8')).style.reference, 'concept.png')
    const next = join(dir, 'next')
    await execute({ ...opts, config, site: join(output, 'play'), output: next }, { ...deps, model })
    assert.deepEqual(stages, [
      'plan',
      'concept',
      'review:concept.png',
      'edit:concept.png',
      'review:reference.png',
      'edit:reference.png',
    ])
    assert.deepEqual(await readFile(join(next, 'reference.png')), await readFile(join(output, 'concept.png')))
  },
)

test(
  'concept rejection does not masquerade as an asset; no-state baseline does not claim certainty',
  optional,
  async (t) => {
    const { site, output, dir } = await sandbox(t)
    await writeFile(join(site, 'index.html'), html)
    const model: Model = {
      async direct() {
        return ProjectSchema.parse({
          ...project,
          checks: [],
          scenarios: [{ id: 'frame', width: 500, height: 300, steps: [{ id: 'capture' }] }],
        })
      },
      async concept() {
        return null
      },
      async review(recipe) {
        assert.equal(recipe.style.reference, null)
      },
      async propose() {
        throw new Error('unexpected')
      },
    }
    const opts: Options = { mode: 'pi', site, output, goal: '首屏', browser, video: false }
    await execute(opts, { ...deps, model })
    const saved = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
    assert.equal(saved.style.reference, null)
    assert.match(saved.rounds[0].reason, /不能确认游戏结果一致/)
    model.concept = async () => '../out/concept.png'
    await assert.rejects(execute({ ...opts, output: join(dir, 'next') }, { ...deps, model }), /设计稿文件名/)
  },
)
