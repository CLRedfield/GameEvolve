import { strict as assert } from 'node:assert'
import { test, type TestContext } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, writeFile, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { stateAndTextChecks } from '../src/core/criteria.js'
import { reviseProject } from '../src/studio/revision.js'
import { RegressionIndex } from '../src/core/regression.js'
import { resourceReads, servedPath } from '../src/browser/site.js'
import { emptyCapture } from '../src/browser/contracts.js'
import { Workspace } from '../src/core/workspace.js'
import { Controller } from '../src/agent/control.js'
import { execute } from '../src/core/index.js'
import { PiModel } from '../src/pi/index.js'
import { type Ask } from '../src/pi/client.js'
import { ProjectSchema, type Evidence } from '../src/core/contracts.js'
import {
  proposeDesign,
  productionBoard,
  checkAudit,
  validateCoverage,
  verifyOutcomes,
} from '../src/agent/production.js'
import { inspectProduct, retainStandards } from '../src/agent/product.js'
import { consult } from '../src/agent/library.js'
import { restoreProduction } from '../src/agent/producer.js'
import { writeReport } from '../src/report/html.js'
import { summary } from '../src/report/results.js'
import { continueTask } from '../src/desktop/thread.js'
import { defaults } from '../src/desktop/preferences.js'
import { layout } from '../src/storage/layout.js'
import { indexInput, sealVersion, exportVersion } from '../src/storage/versions.js'
import { designSchema } from '../src/agent/production-schema.js'
import { TaskSchema } from '../src/engine.js'
import type { Channel } from '../src/browser/index.js'

const request = '制作点灯解谜：点亮灯塔，再用复位重新挑战。'
const design = designSchema.parse({
  title: '点灯',
  vision: '找到正确的光路',
  audience: '桌面解谜玩家',
  controls: '鼠标点灯和复位',
  loop: '观察、点亮、复位',
  duration: '单题短局，以解法而非等待计时',
  progression: '解开后可立即重试',
  presentation: '夜色中暖光提示通路',
  systems: [{ name: '灯塔', rules: '灭灯可点亮，灯亮后可复位' }],
  playtest: ['首次游玩是否不用文字就能理解明暗变化？'],
  journeys: [{ item: 'retry', route: '点亮灯塔后复位，重新开始同一道题' }],
  items: [
    {
      id: 'light',
      title: '点亮',
      design: '通过灯塔按钮改变光路',
      quantity: 1,
      unit: '条',
      variety: '明暗变化',
      acceptance: '点击后灯亮',
    },
    {
      id: 'retry',
      title: '复位',
      design: '重置灯光',
      quantity: 1,
      unit: '种',
      variety: '可另选走法',
      acceptance: '通关后还原未点亮状态',
    },
  ],
  stages: [
    { id: 'a', title: '操作灯塔', items: ['light'], after: [], approach: '建立点亮交互' },
    { id: 'b', title: '第二次挑战', items: ['retry'], after: ['a'], approach: '在亮灯后重新开始' },
  ],
})

test('创造：承诺不能消失、缩量、重复认领或由文字评审替代实测', () => {
  const plan = proposeDesign(undefined, design, request, [])
  assert.throws(
    () => proposeDesign(plan, { ...design, items: design.items.slice(0, 1) }, request, []),
    /不能删除/,
  )
  const more = structuredClone(design)
  more.items[0].quantity = 3
  assert.throws(
    () => proposeDesign(proposeDesign(undefined, more, request, []), design, request, []),
    /不能删除/,
  )
  const invalid = structuredClone(plan)
  invalid.design.stages[1].items = ['light']
  assert.throws(() => productionBoard(invalid), /重复/)
  invalid.design.stages.pop()
  assert.throws(() => productionBoard(invalid), /遗漏/)
  assert.throws(
    () =>
      checkAudit(['light', 'retry'], {
        gaps: [],
        findings: [{ item: 'light', verdict: 'pass', reason: '亮灯成功' }],
      }),
    /retry/,
  )
  assert.throws(() => TaskSchema.parse({ mode: 'pi', site: '', goal: request }))
  assert.throws(() => TaskSchema.parse({ mode: 'local', site: '', create: true, goal: request }))
  assert.equal(TaskSchema.parse({ mode: 'pi', site: '', create: true, goal: request }).create, true)
  const split = structuredClone(design)
  split.stages[1].after = []
  split.stages.reverse()
  assert.equal(proposeDesign(plan, split, request, []).revision, 2)
  split.stages[1].after = ['b']
  split.stages[0].after = ['a']
  assert.throws(() => proposeDesign(plan, split, request, []), /循环/)
})

async function sandbox(t: TestContext) {
  const root = join(await realpath(tmpdir()), 'codex-' + randomUUID())
  await mkdir(root)
  t.after(async () => {
    assert.equal(await realpath(root), root)
    assert.ok(
      (await readdir(root, { recursive: true, withFileTypes: true })).every((d) => !d.isSymbolicLink()),
    )
    await rm(root, { recursive: true, maxRetries: 4 })
  })
  return root
}

function author(reject = false, modules = false) {
  const audit: string[][] = []
  let plans = 0
  const ask: Ask = async (schema, _, payload) => {
    const d = payload as Record<string, any>
    if (d.required) {
      audit.push(d.required)
      return schema.parse({
        gaps:
          reject && d.checks
            ? ['只改变了数字，没有真正点亮']
            : d.design?.items.length === 1
              ? ['没有规划重试']
              : [],
        findings: d.required.map((item: string) => ({ item, verdict: 'pass', reason: '实机与预期一致' })),
      })
    }
    if (d.strategy === 'plan') {
      const production = plans++
        ? design
        : {
            ...design,
            journeys: [{ item: 'light', route: '点亮第一盏灯' }],
            items: design.items.slice(0, 1),
            stages: design.stages.slice(0, 1),
          }
      return schema.parse({
        reason: '请求审阅',
        production,
        actions: [{ tool: 'finish', title: '策划', complete: true, reply: '请审阅制作计划' }],
      })
    }
    const first = !d.production?.proofs.length
    const item = first ? 'light' : 'retry'
    if (d.files)
      return schema.parse({
        reason: '制作操作',
        action: {
          tool: 'trial',
          title: item,
          hypothesis: item,
          refinement: '',
          edits: [
            {
              path: 'game.js',
              before: '',
              after:
                'let lit=false;window.render_game_to_text=()=>JSON.stringify({lit' +
                (first ? '' : ',canReset:lit') +
                '});' +
                'document.querySelector("#game").innerHTML=\'<button id="light">Light</button><span id="view">Off</span>\';' +
                'document.querySelector("#light").onclick=()=>{lit=true;document.querySelector("#view").textContent="On"};' +
                (first
                  ? ''
                  : 'const b=document.createElement("button");b.id="retry";b.textContent="Retry";b.onclick=()=>{lit=false;document.querySelector("#view").textContent="Off"};document.body.append(b);'),
            },
            ...(!first || !modules
              ? []
              : [
                  { path: 'ge-night.css', before: '', after: 'button { color: navy }' },
                  { path: 'style.css', before: '', after: '@import url("ge-night.css"); body { margin: 0 }' },
                ]),
          ],
        },
      })
    assert.ok(audit.length < 8)
    return schema.parse({
      reason: '按依赖制作',
      ...(!d.production && { production: design }),
      actions: [
        {
          tool: 'experiment',
          title: item,
          goalId: first ? 'a' : 'b',
          files: modules && first ? ['game.js', 'style.css', 'ge-night.css'] : ['game.js'],
          brief: item,
          scenes: [
            {
              id: item,
              state: 'render_game_to_text',
              steps: [
                { id: 'observe' },
                { id: 'on', click: '#light' },
                ...(first ? [] : [{ id: 'off', click: '#retry' }]),
              ],
            },
          ],
          reuse: [],
          coverage: [{ item, targets: first ? [0] : [0, 1] }],
          criteria: {
            visual: false,
            targets: [
              {
                metric: 'state',
                key: 'lit',
                op: 'eq',
                scenario: item,
                step: first ? 'on' : 'off',
                value: first,
              },
              ...(first
                ? []
                : [{ metric: 'state', key: 'lit', op: 'eq', scenario: item, step: 'on', value: true }]),
            ],
          },
        },
      ],
    })
  }
  const model = new PiModel({ skillsRoot: 'absent' }, ask)
  const signal = AbortSignal.timeout(90000)
  const controller = new Controller(signal, () => {})
  return {
    audit,
    controller,
    model,
    planner: model.planner,
    signal,
    log: () => {},
    report: (out: string, data: Record<string, unknown>) =>
      writeReport(join(process.cwd(), 'resources'), out, data),
  }
}
const browser = process.env.GAMEEVOLVE_BROWSER as Channel
const create = { mode: 'pi' as const, create: true, browser, video: false, goal: request, rounds: 1 }
const read = async (output: string) =>
  ProjectSchema.parse(JSON.parse(await readFile(join(output, 'project.json'), 'utf8')))

test('创造：模型声称制作完成不能充当实机验收；未开始的计划可继续', async (t) => {
  const output = join(await sandbox(t), 'game')
  const deps = author()
  const status = await execute(
    { ...create, site: '', output },
    {
      ...deps,
      planner: {
        ...deps.planner,
        plan: async () => ({
          reason: '声称完成',
          knowledge: [],
          production: design,
          actions: [{ tool: 'finish', title: '宣称已交付', reply: '已经全部完成', complete: true }],
        }),
      },
    },
  )
  assert.equal(status, 'partial')
  assert.deepEqual((await read(output)).production?.proofs, [])
  assert.ok(deps.controller.current.readonly)
})

test(
  '创造：空目录 → 第一个可玩版本 → 用清单继续，新增控件只在候选上首测，旧路线持续回归',
  { skip: !browser },
  async (t) => {
    const root = await sandbox(t)
    const site = join(root, 'empty')
    await mkdir(site)
    const output = join(root, 'first')
    const a = author()
    const stages: string[] = []
    const status = await execute(
      { ...create, site, output },
      {
        ...a,
        stageVerified: async (project, engine) => {
          assert.equal(engine, 'web')
          stages.push(project.production!.proofs.at(-1)!.stage)
          assert.match(await readFile(join(output, 'play', 'game.js'), 'utf8'), /lit=true/)
        },
      },
    )
    assert.deepEqual(stages, ['a'])
    assert.equal(status, 'partial', JSON.parse(await readFile(join(output, 'run.json'), 'utf8')).reason)
    assert.deepEqual(await readdir(site), [])
    assert.deepEqual(a.controller.current.board?.done, ['a'], JSON.stringify(a.controller.current.events))
    assert.deepEqual(
      (await read(output)).production?.proofs.map((s) => s.stage),
      ['a'],
    )
    const b = author()
    const next = join(root, 'second')
    const result = await execute(
      { ...create, site: join(output, 'play'), config: join(output, 'project.json'), output: next },
      b,
    )
    assert.equal(result, 'passed', JSON.stringify(b.controller.current.events))
    assert.deepEqual(b.controller.current.board?.done, ['a', 'b'])
    assert.deepEqual(b.audit.at(-1), ['light', 'retry'])
    assert.equal((await read(next)).production?.proofs.length, 2)
    const project = await read(next)
    assert.deepEqual(
      project.scenarios.map((s) => stateAndTextChecks(project, s)),
      [0, 1, 2],
    )
    assert.deepEqual(restoreProduction(project.production!, project).board.done, ['a', 'b'])
    const source = randomUUID()
    const revision = {
      kind: 'acceptance' as const,
      item: 'light',
      after: '点亮并显示能量读数',
      reason: '提供第二种反馈',
    }
    const edited = reviseProject(source, project, revision)
    assert.deepEqual(edited.record.recheck, ['操作灯塔', '第二次挑战'])
    assert.deepEqual(restoreProduction(edited.project.production!, edited.project).board.done, [])
    const second = reviseProject(source, project, { ...revision, item: 'retry' })
    assert.deepEqual(restoreProduction(second.project.production!, second.project).board.done, ['a'])
    assert.notEqual(edited.record.fingerprint, second.record.fingerprint)
    assert.deepEqual(edited.project.scenarios, project.scenarios)
    assert.deepEqual(
      edited.project.scenarios.map((s) => stateAndTextChecks(edited.project, s)),
      [0, 0, 0],
    )
    assert.equal(project.production!.proofs.length, 2)
    assert.equal(project.production!.design.items[0].acceptance, '点击后灯亮')
    assert.throws(() => reviseProject(source, project, { ...revision, item: 'forgotten' }), /未找到/)
    assert.throws(() => reviseProject(source, project, { ...revision, after: '点击后灯亮' }), /不同/)
    const run = JSON.parse(await readFile(join(next, 'run.json'), 'utf8'))
    assert.equal(run.status, 'passed')
    assert.equal(run.rounds.at(-1).captures.length, 3)
    // Creation stores its promises in proofs, not in step.expect. A later
    // local check and a producer hand-off must actually read them again.
    const { log, report } = author()
    const check = {
      mode: 'local' as const,
      browser,
      video: false,
      rounds: 0,
      site: join(next, 'play'),
      config: join(next, 'project.json'),
    }
    const verified = join(root, 'verified')
    const agreement = {
      visual: false,
      targets: [
        {
          metric: 'state' as const,
          key: 'canReset',
          op: 'eq' as const,
          scenario: 'retry',
          step: 'on',
          value: true,
        },
      ],
    }
    assert.equal(await execute({ ...check, output: verified }, { log, report, agreement }), 'passed')
    const proof = JSON.parse(await readFile(join(verified, 'run.json'), 'utf8'))
    assert.equal(proof.measured.retained.length, 4)
    assert.ok(
      proof.measured.retained.every(
        (t: { count: number; passed: number }) => t.count > 0 && t.passed === t.count,
      ),
    )
    const path = join(verified, 'play', 'game.js')
    const sourceText = await readFile(path, 'utf8')
    assert.ok(sourceText.includes('lit=true'))
    await writeFile(path, sourceText.replace('lit=true', 'lit=false'))
    const broken = join(root, 'broken')
    assert.equal(
      await execute({ ...check, site: join(verified, 'play'), output: broken }, { log, report }),
      'partial',
    )
    const rejection = JSON.parse(await readFile(join(broken, 'run.json'), 'utf8'))
    assert.ok(rejection.rounds[0].issues.some((i: { probe: string }) => i.probe === 'lit'))
  },
)

test('创造：未指定目录也能建档；内容评审拒绝时不保留代码、不完成阶段', { skip: !browser }, async (t) => {
  const root = await sandbox(t)
  const output = join(root, 'game')
  const deps = author(true, true)
  assert.equal(await execute({ ...create, site: '', output }, deps), 'partial')
  assert.equal((await read(output)).production?.proofs.length, 0)
  assert.equal((await read(output)).scenarios.length, 1)
  assert.match(await readFile(join(output, 'play', 'game.js'), 'utf8'), /^\/\/ Game entry/)
  assert.ok(!(await readdir(join(output, 'play'))).includes('ge-night.css'))
  assert.ok(!(await read(output)).editable.includes('ge-night.css'))
  assert.equal(JSON.parse(await readFile(join(output, 'run.json'), 'utf8')).play, null)
  assert.deepEqual(deps.audit.at(-1), ['light'])
})

test('创造：只有库存、复用同一结果或操作前已达标，均不能证明关卡的变化', () => {
  const plan = proposeDesign(undefined, design, request, [])
  plan.design.items[0].quantity = 12
  const project = ProjectSchema.parse({
    name: '灯',
    goal: request,
    style: { name: '夜', brief: '夜景', rules: ['明暗'] },
    editable: [],
    scenarios: [
      {
        id: 'route',
        width: 800,
        height: 600,
        state: '@dom',
        steps: [{ id: 'start' }, { id: 'one', click: '#lamp' }, { id: 'two', click: '#next' }],
      },
    ],
  })
  const target = (step: string, key: string, value: number) => ({
    scenario: 'route',
    step,
    key,
    metric: 'state' as const,
    op: 'eq' as const,
    value,
  })
  const criteria = {
    visual: false,
    targets: [target('start', 'total', 12), target('one', 'level', 1), target('two', 'level', 2)],
  }
  const bind = (targets: number[]) =>
    validateCoverage(plan, 'a', criteria, [{ item: 'light', count: 0, targets }], project)
  assert.throws(() => bind([0]), /数量本身/)
  assert.throws(() => bind([0, 1]), /抽测/)
  assert.throws(() => bind([0, 1, 1]), /同一观察/)
  const links = bind([0, 1, 2])
  assert.throws(
    () => validateCoverage(plan, 'b', criteria, [{ item: 'retry', targets: [1] }], project),
    /全程试玩/,
  )
  const evidence: Evidence = {
    issues: [],
    errors: [],
    visual: {},
    captures: [
      {
        scenario: 'route',
        video: null,
        timing_ms: null,
        duration_ms: 2,
        errors: [],
        frames: ['start', 'one', 'two'].map((step, i) => ({
          step,
          state: { total: 12, level: i },
          time_ms: i,
          image: '',
          probes: {},
          input: i ? 'click' : undefined,
        })),
      },
    ],
  }
  verifyOutcomes(links, criteria, evidence, plan.design)
  const review = () => inspectProduct(plan, [{ criteria, coverage: links }], evidence)
  assert.throws(review, /仅核实 2\/12/)
  retainStandards(plan, [{ item: 'light', policy: 'sample', minimum: 2, reason: '独立样本；不是关卡通关' }])
  assert.equal(review().receipts[0].scope, 'sample')
  assert.throws(
    () => retainStandards(plan, [{ item: 'light', policy: 'sample', minimum: 1, reason: '改口' }]),
    /不能替换/,
  )
  evidence.captures[0].frames[0].state.level = 1
  assert.throws(() => verifyOutcomes(links, criteria, evidence, plan.design), /操作前后/)
})

test(
  '创造：策划漏需求被退回，按方案继续跨阶段复测，新模块只随通过的版本归档和导出',
  { skip: !browser },
  async (t) => {
    const root = await sandbox(t)
    const out = join(root, 'plan')
    const task = TaskSchema.parse({ ...create, site: '', access: 'auto', strategy: 'plan' })
    const a = author()
    let digest = ''
    const status = await execute(
      { ...create, site: '', output: out },
      {
        ...a,
        strategy: 'plan',
        freezeSite: true,
        frozen: (f) => {
          digest = f.digest
        },
      },
    )
    assert.equal(status, 'passed', JSON.stringify(a.controller.current.events))
    assert.deepEqual(a.audit, [['light'], ['light', 'retry']])
    assert.equal(a.controller.current.readonly, true)
    assert.deepEqual((await read(out)).production?.proofs, [])
    assert.ok((await read(out)).editable.includes('game.js'))
    const follow = continueTask(
      {
        id: 'plan',
        started: 0,
        logs: [],
        task,
        output: out,
        status,
        workflow: a.controller.current,
        frozen: { site: true, config: false, digest },
      },
      '按方案继续',
      { strategy: 'auto', rounds: 2 },
      defaults,
    )
    assert.equal(follow.create, true)
    assert.equal(follow.site, join(out, 'input'))
    assert.equal(follow.config, join(out, 'project.json'))
    const paths = layout(join(root, 'data'))
    const output = join(paths.history, 'test')
    const b = author(false, true)
    const result = await execute(
      {
        ...create,
        site: follow.site,
        goal: undefined,
        feedback: follow.feedback,
        config: follow.config,
        output,
        rounds: 2,
        access: follow.access,
      },
      { ...b, inheritAccess: true },
    )
    assert.equal(result, 'passed', JSON.stringify(b.controller.current.events))
    assert.deepEqual(b.audit, [['light', 'retry'], ['light'], ['light', 'retry']])
    const project = await read(output)
    assert.equal(project.production?.request, request)
    assert.deepEqual(
      project.production?.proofs.map((p) => p.readings[0].value),
      [true, false],
    )
    assert.ok(project.editable.includes('ge-night.css'))
    const report = await summary(output)
    assert.equal(report.error, '')
    assert.equal(report.rounds.length, 3)
    assert.equal(report.has_report, true)
    const input = await indexInput(follow.site, output, await readdir(follow.site), undefined, paths)
    const edited = new Map<string, string>()
    for (const file of report.changes!.files)
      edited.set(
        file.path,
        createHash('sha256')
          .update(await readFile(join(output, 'play', file.path)))
          .digest('hex'),
      )
    assert.ok(edited.has('ge-night.css'))
    await assert.rejects(sealVersion(paths, output, edited, input), /未授权/)
    await sealVersion(paths, output, edited, input, true)
    const exported = await exportVersion(paths, output, join(output, '新游戏'), root)
    assert.match(await readFile(join(exported, 'ge-night.css'), 'utf8'), /navy/)
    assert.match(await readFile(join(exported, 'game.js'), 'utf8'), /retry/)
  },
)
test('创造：独立目录、研究和工程依赖不能悬空、循环或被重规划抹去', () => {
  const d = structuredClone(design)
  d.items[0].catalog = [{ id: 'lamp', role: '灯塔点亮', signal: 'lit', value: true }]
  d.items[1].catalog = [{ id: 'again', role: '回到灭灯', needs: ['lamp'], signal: 'lit', value: false }]
  d.studies = [
    { id: 'times', item: 'retry', key: 'lit', measure: 'changes', min: 2, question: '复位有两次变化吗' },
  ]
  const plan = proposeDesign(undefined, d, request, [])
  assert.throws(() => proposeDesign(plan, design, request, []), /目录/)
  assert.throws(() => proposeDesign(plan, { ...d, studies: [] }, request, []), /体验研究/)
  assert.throws(
    () =>
      proposeDesign(
        undefined,
        {
          ...d,
          architecture: {
            choice: '自选',
            modules: [{ path: 'game.js', role: '调度', needs: ['unknown.js'] }],
          },
        },
        request,
        [],
      ),
    /依赖不存在/,
  )
  d.items[0].catalog[0].needs = ['again']
  assert.throws(() => proposeDesign(undefined, d, request, []), /循环/)
})

test(
  '创造：独立复查真实重玩；模块由候选加载，验收指标来自实际状态，档案可检索',
  { skip: !browser },
  async (t) => {
    const output = join(await sandbox(t), 'game')
    const deps = author()
    const base = deps.planner
    const result = await execute(
      { ...create, site: '', output, rounds: 2 },
      {
        ...deps,
        planner: {
          ...base,
          async plan(data, images) {
            const batch = await base.plan(data, images)
            if (batch.production) {
              batch.production.architecture = {
                choice: '固定种子',
                modules: [{ path: 'ge-roll.mjs', kit: 'random', role: '重放' }],
              }
              batch.production.items[1].catalog = [
                { id: 'restart', role: '重玩', signal: 'lit', value: false },
              ]
              batch.production.studies = [
                {
                  id: 'switch',
                  item: 'retry',
                  key: 'lit',
                  measure: 'changes',
                  min: 2,
                  question: '灯能否回到原状态',
                },
              ]
              const a = batch.actions[0]
              if (a.tool === 'experiment') a.files!.push('ge-roll.mjs')
            }
            return batch
          },
          async trial(...args) {
            const decision = await base.trial(...args)
            if (decision.action.tool === 'trial') {
              const edit = decision.action.edits[0]
              edit.after =
                'import("./ge-roll.mjs").then(({random})=>{const roll=random("night");' +
                edit.after.replace('lit=false;', 'lit=roll()>1;') +
                '})'
            }
            return decision
          },
          async auditProduction(kind, data, images) {
            const audit = await base.auditProduction!(kind, data, images)
            if (kind === 'design')
              audit.standards = [
                { item: 'retry', policy: 'endpoint', key: 'lit', value: false, reason: '同一局复位' },
              ]
            if ('final' in data && data.final)
              audit.challenges = [
                {
                  item: 'retry',
                  scenario: 'retry',
                  actions: ['on', 'off', 'on'],
                  risk: '复位后应能再次点亮',
                  key: 'lit',
                  value: true,
                },
              ]
            return audit
          },
        },
      },
    )
    assert.equal(result, 'passed', JSON.stringify(deps.controller.current.events))
    const p = await read(output)
    const proof = p.production!.proofs.at(-1)!
    assert.equal(proof.measurements![0].value, 2)
    assert.deepEqual(proof.measurements![0].paths, [
      { route: 'retry', first: 'false', last: 'false', distinct: 2, plateau: 0 },
    ])
    assert.deepEqual(proof.receipts!.find((r) => r.item === 'retry')?.witnessed, ['restart'])
    assert.match(consult(p, 'evidence', 'retry').page, /复位后应能再次点亮/)
    assert.match(await readFile(join(output, 'play', 'ge-roll.mjs'), 'utf8'), /export function random/)
    assert.equal((await readdir(join(output, 'evidence'))).filter((d) => d.includes('-probe-')).length, 2)
  },
)

test('创造：只抽测开头应补足路线，复用同一提案，不重复占用开发轮次', { skip: !browser }, async (t) => {
  const output = join(await sandbox(t), 'game')
  const controller = new Controller(AbortSignal.timeout(90000), () => {})
  const goal = '依次点亮十二座灯塔'
  const production = {
    ...design,
    journeys: [{ item: 'light', route: goal }],
    stages: design.stages.slice(0, 1),
    items: [{ ...design.items[0], quantity: 12, acceptance: goal }],
  }
  let proposals = 0
  const model = new PiModel({ skillsRoot: 'absent' }, async (schema, _, payload) => {
    const data = payload as Record<string, any>
    if (data.required)
      return schema.parse({ gaps: [], findings: [{ item: 'light', verdict: 'pass', reason: '核对' }] })
    if (data.files) {
      proposals++
      return schema.parse({
        reason: goal,
        action: {
          tool: 'trial',
          title: goal,
          hypothesis: goal,
          refinement: '',
          edits: [
            {
              path: 'game.js',
              before: '',
              after:
                'const lamps=Array(12).fill(false);const b=document.createElement("button");document.body.append(b);' +
                'b.textContent="Light";let n=0;b.onclick=()=>{if(n<lamps.length)lamps[n++]=true;b.textContent="Lit "+n};' +
                'window.render_game_to_text=()=>JSON.stringify({lit:n,total:lamps.length})',
            },
          ],
        },
      })
    }
    const n = data.production?.recentFailure ? 12 : 2
    const target = (step: string, key: string, value: number) => ({
      scenario: 'all',
      step,
      key,
      value,
      metric: 'state',
      op: 'eq',
    })
    return schema.parse({
      reason: goal,
      ...(!data.production && { production }),
      actions: [
        {
          tool: 'experiment',
          title: goal,
          brief: goal,
          goalId: 'a',
          files: ['game.js'],
          reuse: [],
          scenes: [
            {
              id: 'all',
              state: 'render_game_to_text',
              steps: [
                { id: 'start' },
                ...Array.from({ length: n }, (_, i) => ({ id: 's' + (i + 1), click: 'button' })),
              ],
            },
          ],
          coverage: [{ item: 'light', targets: [0, 1, 2], count: 0 }],
          criteria: {
            visual: false,
            targets: [target('start', 'total', 12), target('s1', 'lit', 1), target('s' + n, 'lit', n)],
          },
        },
      ],
    })
  })
  const deps = author()
  const result = await execute(
    { ...create, goal, output, site: '', rounds: 2 },
    { ...deps, model, controller, planner: model.planner },
  )
  assert.equal(result, 'passed', JSON.stringify(controller.current.events))
  assert.equal(proposals, 1)
  const p = (await read(output)).production!
  assert.equal(p.proofs[0].receipts![0].scope, 'complete')
  assert.match(p.lessons!.at(-1)!.issue, /2\/12/)
})
test('创造：局部复测只复用双测无关路线；路由、内容或共享入口变更时失效，稀疏候选不泄漏', async (t) => {
  const root = await sandbox(t)
  const site = join(root, 'site')
  await mkdir(site)
  await writeFile(join(site, 'index.html'), '<script src="a.js"></script>')
  for (const name of ['a.js', 'b.js']) await writeFile(join(site, name), 'let n=1')
  const ws = await Workspace.create(site, join(root, 'out'), ['a.js'])
  await ws.snapshot()
  const project = ProjectSchema.parse({
    name: '局部复测',
    goal: request,
    editable: ['a.js'],
    style: { name: '夜', brief: '夜景', rules: ['光'] },
    scenarios: ['a', 'b'].map((id) => ({
      id,
      state: 'render_game_to_text',
      seed: id,
      width: 800,
      height: 600,
      steps: [{ id: 'start' }],
    })),
  })
  const play = () =>
    project.scenarios.map((s) => {
      const capture = emptyCapture(s.id)
      resourceReads.set(capture, new Set(['index.html', s.id + '.js']))
      return capture
    })
  const cache = (await RegressionIndex.build(ws.root, project, play(), play()))!
  assert.ok(await cache.matches(ws.root, project))
  assert.deepEqual(cache.unaffected(['a.js'], project.scenarios), [1])
  assert.deepEqual(cache.unaffected(['unknown.js'], project.scenarios), [])
  assert.deepEqual(cache.unaffected(['index.html'], project.scenarios), [])
  const revised = structuredClone(project)
  revised.scenarios[1].seed = 'other'
  assert.equal(await cache.matches(ws.root, revised), false)
  let mount = ''
  await ws.trial(
    [{ path: 'a.js', before: '1', after: '2' }],
    async (dir) => {
      mount = dir
      assert.deepEqual(await readdir(dir), ['a.js'])
      assert.equal(await readFile(await servedPath(dir, 'a.js'), 'utf8'), 'let n=2')
      assert.equal(await readFile(await servedPath(dir, 'b.js'), 'utf8'), 'let n=1')
      await assert.rejects(servedPath(dir, '../b.js'))
      return false
    },
    false,
    true,
  )
  await assert.rejects(servedPath(mount, 'b.js'))
  assert.equal(await readFile(join(ws.root, 'a.js'), 'utf8'), 'let n=1')
  await writeFile(join(ws.root, 'b.js'), 'let n=2')
  assert.equal(await cache.matches(ws.root, project), false)
})
