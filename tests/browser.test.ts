import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { link, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Browser, ScenarioSchema, StepSchema, type Channel } from '../src/browser/index.js'
import { observeStep } from '../src/core/observation.js'
import { CriteriaSchema, measurements } from '../src/core/criteria.js'
import { asset } from '../src/browser/site.js'
import { previewGame } from '../src/browser/browser.js'
import { Workspace, restoreArtwork } from '../src/core/workspace.js'
import { ArtDirector } from '../src/core/art.js'
import { ProjectSchema } from '../src/core/contracts.js'
import { Recorder } from '../src/studio/record.js'
import { scenarioFor, tourSchema } from '../src/studio/tours.js'
import { prepareTrial, runExperiment } from '../src/studio/trials.js'
import { labPlan, summary, conclusion, experimentSchema } from '../src/studio/balance.js'
import { dimensions } from '../src/studio/raster.js'
import { pixelDifference } from '../src/studio/compare-art.js'
import { contentId, installAsset } from '../src/studio/artwork.js'
import { catalog, traceAssets } from '../src/studio/catalog.js'
import { inspectGame } from '../src/studio/inspect.js'
import { verifyReading } from '../src/studio/delivery.js'
import { emptyCapture } from '../src/browser/contracts.js'
import { verifyTour } from '../src/studio/replay.js'

const channel = process.env.GAMEEVOLVE_BROWSER as Channel | undefined
const browserOnly = { skip: !channel && '设置 GAMEEVOLVE_BROWSER=chrome 运行实机采集' }

async function sandbox(t: TestContext) {
  const root = join(await realpath(tmpdir()), 'codex-' + randomUUID())
  const site = join(root, 'site')
  await mkdir(site, { recursive: true })
  t.after(async () => {
    assert.equal(await realpath(root), root)
    await rm(root, { recursive: true, maxRetries: 3 })
  })
  return { site, root }
}

test('资源索引解析相对路径；两遍实机加载与字面引用分开，拒绝越权或不匹配的替换', browserOnly, async (t) => {
  const { site, root } = await sandbox(t)
  const content = await readFile(join('resources', 'example', 'game', 'coast.png'))
  const id = contentId(content)
  const css = '/* literal */\nbody{background-image:url("../图/海%20岸.png?ver=2#hero")}'
  const html =
    '<meta charset=utf-8><link href="css/app.css" rel="stylesheet"><script>const other = "./unused.png"</script>'
  await mkdir(join(site, 'css'))
  await mkdir(join(site, '图'))
  const files: [string, Buffer][] = [
    ['index.html', Buffer.from(html)],
    ['css/app.css', Buffer.from(css)],
    ['图/海 岸.png', content],
    ['unused.png', content],
  ]
  for (const [path, data] of files) await writeFile(join(site, path), data)
  const project = ProjectSchema.parse({
    name: '海岸',
    goal: '加载',
    editable: [],
    style: { name: '雾岬', brief: '蓝色', rules: ['保留背景'] },
    scenarios: [{ id: '初始画面', width: 390, height: 750, steps: [{ id: '观察' }] }],
  })
  const signal = new AbortController().signal
  const c = await catalog(site, new Map(files.map(([k, v]) => [k, contentId(v)])), project.style, signal)
  assert.equal(c.count, 2)
  assert.deepEqual(c.assets[0].refs, [{ file: 'css/app.css', line: 2 }])
  assert.equal(c.assets[1].references, 1)
  const trace = await traceAssets(
    { site, temp: root, signal, channel: channel! },
    c.digest,
    project,
    new Set(c.assets.map((a) => a.name)),
  )
  assert.deepEqual(trace.routes[0].reads, ['图/海 岸.png'])
  assert.ok(trace.routes[0].stable)
  const replacement = { stamp: { path: 'unused.png', before: '1'.repeat(64), after: id }, data: content }
  await assert.rejects(installAsset(site, replacement), /原图已变化/)
  for (const path of ['../unused.png', 'index.html', 'ge-art-' + id + '.webp']) {
    await assert.rejects(
      installAsset(site, { ...replacement, stamp: { ...replacement.stamp, path } }),
      /替换图校验失败/,
    )
  }
  assert.equal(contentId(await readFile(join(site, 'unused.png'))), id)
  assert.equal(dimensions('test.png', content).kind, 'png')
  assert.throws(() => dimensions('test.jpg', content), /图片内容与格式不符/)
  const a = { image: '', pixels: Buffer.from([0, 0, 0, 255, 100, 100, 100, 255]) }
  const b = { image: '', pixels: Buffer.from([0, 0, 0, 255, 200, 100, 100, 255]) }
  assert.equal(pixelDifference(a, b), 50)
  assert.equal(pixelDifference(a, b, new Uint8Array([1, 0])), 0)
  assert.equal(pixelDifference(a, b, new Uint8Array([0, 1])), 100)
})

test('策略对照：同种子配对，探索与留出分开；失败和漂移不得变成有效胜率', browserOnly, async (t) => {
  const { site, root } = await sandbox(t)
  await writeFile(
    join(site, 'index.html'),
    `<meta charset=utf-8>
   <button id=plus>+</button><button id=minus>-</button><button id=reset>Reset</button><button id=stale disabled>Off</button>
   <script>
    let score=Math.floor(Math.random()*1000),phase="playing"
    plus.onclick=()=>{score+=1;phase="won"}
    minus.onclick=()=>{score-=1;phase="lost"}
    reset.onclick=()=>{score=0;phase="playing"}
    window.read=()=>({score,status:phase,clock:performance.timeOrigin%1e9})
   </script>`,
  )
  const route = (id: string) => ({
    id,
    state: 'read',
    width: 480,
    height: 320,
    steps: [
      { id: '按键', click: '#' + id, expect: { score: 9999 }, delay_ms: 0 },
      { id: '重来', click: '#reset', delay_ms: 0 },
    ],
  })
  const project = ProjectSchema.parse({
    name: '实验',
    goal: '比较',
    style: { name: '明', brief: '白', rules: ['清晰'] },
    editable: [],
    scenarios: ['plus', 'minus', 'stale'].map(route),
  })
  const plan = labPlan.parse({
    question: '得分高两点？',
    view: 'route:plus',
    choices: ['route:plus', 'route:minus', 'route:stale'],
    series: 'test',
    training: 2,
    holdout: 2,
    metric: 'value',
    field: 'score',
    margin: 2,
    direction: 'higher',
  })
  const log: number[] = []
  const opts = { site, temp: root, channel: channel!, signal: new AbortController().signal }
  const r = await runExperiment(opts, 'c'.repeat(64), { project }, plan, (n) => log.push(n))
  assert.equal(log.at(-1), 18)
  assert.equal(new Set(r.trials.map((x) => x.seed)).size, 4)
  assert.equal(r.trials.length, 12)
  for (const split of ['training', 'holdout'] as const) {
    const other = summary(r, split, 1)
    assert.equal(other.delta, 2, JSON.stringify(r.trials.slice(0, 3)))
    assert.equal(other.pairs, 2)
    assert.equal(other.losses, 2)
    assert.equal(other.meets, true)
    assert.equal(summary(r, split, 2).valid, 0)
    assert.equal(summary(r, split, 2).meets, undefined)
  }
  assert.ok(r.trials.every((x) => (x.strategy === 2 ? !!x.reason : x.at === 1 && x.steps === 1)))
  const reversed = structuredClone(r)
  for (const t of reversed.trials) if (t.strategy === 1 && t.split === 'holdout') t.value = t.value! + 4
  assert.match(conclusion(reversed, 1), /不一致/)
  const tampered = structuredClone(r)
  tampered.trials[0].rechecked = false
  assert.equal(experimentSchema.safeParse(tampered).success, false)
  assert.equal(project.scenarios[0].steps[0].expect.score, 9999)
  assert.equal(experimentSchema.safeParse({ ...r, trials: r.trials.slice(1) }).success, false)
  assert.throws(() => prepareTrial({ project }, { ...plan, choices: [plan.choices[0], plan.choices[0]] }))
  assert.throws(() => prepareTrial({ project }, { ...plan, field: 'apiKey' }))
  const drift = await runExperiment(
    opts,
    'c'.repeat(64),
    { project },
    { ...plan, choices: plan.choices.slice(0, 2), field: 'clock' },
  )
  assert.equal(drift.trials.filter((t) => t.result === 'drift').length, 4)
  assert.match(conclusion(drift, 1), /不完整/)
})

test('项目体检双测并区分失败、漂移与覆盖：重开不会抹去结局，不存原始状态', browserOnly, async (t) => {
  const { site, root } = await sandbox(t)
  await writeFile(
    join(site, 'index.html'),
    `<meta charset=utf-8><button id=start style="width:28px;height:28px">+</button>
  <script>
    let phase='playing', best=0
    start.onclick=()=>{if(best++===0)phase='won';else phase='playing'}
    const session=crypto.randomUUID()
    window.read=()=>({status:phase,note:'private state'})
    window.unique=()=>({session})
  </script>`,
  )
  const play = {
    id: '试玩',
    state: 'read',
    width: 480,
    height: 300,
    steps: [
      { id: '开局' },
      { id: '通关', click: '#start', expect: { status: 'won' } },
      { id: '重开', click: '#start', expect: { status: 'playing' } },
    ],
  }
  const project = ProjectSchema.parse({
    name: '试玩',
    goal: '练习',
    style: { name: '朴素', brief: '清楚', rules: ['保留原色'] },
    editable: [],
    scenarios: [
      play,
      { ...play, id: '试玩：断言', steps: [{ id: '错', expect: { status: 'lost' } }] },
      { ...play, id: '会话', state: 'unique', steps: [{ id: '读取' }] },
      { ...play, id: '空白', state: null, steps: [{ id: '观察' }] },
    ],
  })
  const r = await inspectGame(
    {
      site,
      temp: root,
      channel: channel!,
      signal: new AbortController().signal,
      // The same stage's extra promise must survive a manual re-inspection.
      agreement: {
        visual: false,
        targets: [
          { metric: 'state', scenario: '试玩', step: '开局', key: 'status', op: 'eq', value: 'playing' },
        ],
      },
    },
    project,
    'd'.repeat(64),
  )
  assert.deepEqual(
    r.routes.map((v) => v.passed),
    [true, false, false, true],
    JSON.stringify(r.findings),
  )
  assert.ok(r.routes[0].wins && !r.routes[0].losses)
  assert.equal(r.routes[0].assertions, 3)
  assert.ok(r.findings.some((f) => f.route === '试玩：断言' && f.step === '错' && f.severity === 'failure'))
  assert.ok(r.findings.some((f) => f.route === '会话' && f.step === '读取' && f.severity === 'failure'))
  assert.ok(r.findings.some((f) => f.route === '空白' && f.severity === 'gap'))
  assert.ok(r.findings.some((f) => f.title.includes('重开') && f.severity === 'gap'))
  assert.ok(r.findings.some((f) => f.route === '试玩' && f.severity === 'risk' && f.fact.includes('28.0')))
  assert.ok(!JSON.stringify(r).includes('private state'))
})

test('交付仅指定读数时，两次均须达到阈值、类型一致、读数稳定，错误不暴露敏感字段', () => {
  const rule = { scenario: '航灯', step: '点亮', field: 'moves', op: 'gte' as const, value: 2 }
  const sample = (moves: number | string) => {
    const capture = emptyCapture(rule.scenario)
    capture.frames.push({ step: rule.step, state: { moves }, probes: {}, image: '', time_ms: 0 })
    return [capture]
  }
  assert.equal(verifyReading(rule, sample(2), sample(2)), '2')
  assert.throws(() => verifyReading(rule, sample(2), sample(3)), /不一致/)
  assert.throws(() => verifyReading(rule, sample('2'), sample('2')), /实测 "2"/)
  assert.throws(() => verifyReading(rule, sample(2), []), /缺少字段/)
  assert.throws(() => verifyReading(rule, sample(2), sample(1)), /实测 1/)
  assert.throws(
    () => verifyReading(rule, sample('sk-' + 'X'.repeat(30)), sample(2)),
    (e: Error) => e.message.includes('凭据') && !e.message.includes('XXX'),
  )
})

test('演示只接受受限游戏输入，拒绝宽选择器、越界点和敏感字段', () => {
  const parse = (gesture: unknown, check?: unknown) =>
    tourSchema.safeParse({
      title: 'x',
      view: 'v',
      actions: [{ gesture, check, delay: 100 }],
    }).success
  assert.equal(parse({ kind: 'click', click: '#play' }), true)
  assert.equal(parse({ kind: 'click', click: 'a,textarea' }), false)
  assert.equal(parse({ kind: 'key', key: 'Control' }), false)
  assert.equal(
    parse({ kind: 'point', point: [300, 5] }, { kind: 'state', field: 'token', value: 'x' }),
    false,
  )
  assert.throws(() =>
    scenarioFor(
      { title: 'x', view: 'v', actions: [{ gesture: { kind: 'point', point: [300, 20] }, delay: 0 }] },
      [ScenarioSchema.parse({ id: 'v', width: 260, height: 240, steps: [{ id: 'a' }] })],
    ),
  )
})

test(
  '浏览器实录：跳过表单和合成输入，标记操作；双测区分观察、失败、通过和漂移',
  { ...browserOnly, timeout: 55000 },
  async (t) => {
    const { site, root } = await sandbox(t)
    const pageFile = join(site, 'index.html')
    const source = `<body data-ge-state='{"n":0}'><input type="password"><button id="add">Play</button>
    <output id="out">0</output>
    <script>let n=0; add.onclick=()=>{out.textContent=String(++n);document.body.dataset.geState=JSON.stringify({n})}</script>`
    await writeFile(pageFile, source)
    const scene = ScenarioSchema.parse({
      id: 'demo',
      width: 640,
      height: 360,
      state: '@dom',
      steps: [{ id: 'start' }],
    })
    const recorder = new Recorder()
    try {
      const page = await recorder.open(site, scene, channel!, true)
      await page.locator('input').pressSequentially('test')
      await page.evaluate(() => document.querySelector('button')!.click())
      await page.locator('#add').click()
      await page.keyboard.press('F8')
      await page.keyboard.press('F9')
      await recorder.done
    } finally {
      await recorder.stop()
    }
    const { actions } = recorder.current
    assert.equal(actions.length, 1)
    assert.deepEqual(actions[0].gesture, { kind: 'click', click: '#add' })
    assert.ok(actions[0].note)
    const replay = () =>
      verifyTour(
        site,
        root,
        scenarioFor({ title: '检查', view: 'demo', actions }, [scene]),
        channel!,
        t.signal,
      )
    assert.equal((await replay()).status, 'observed')
    actions[0].check = { kind: 'state', field: 'n', value: 2 }
    assert.equal((await replay()).status, 'failed')
    actions[0].check = { kind: 'text', selector: '#out', includes: '1' }
    assert.equal((await replay()).status, 'passed')
    await writeFile(pageFile, source.replace('JSON.stringify({n})', 'JSON.stringify({n,t:Date.now()})'))
    assert.equal((await replay()).status, 'drift')
  },
)

test('步骤输入互斥、文本断言引用、视口边界和默认值', () => {
  const step = StepSchema.parse({ id: '开始' })
  assert.equal(step.click, null)
  assert.equal(step.delay_ms, 100)
  for (const data of [{ key: 'Enter', click: '#ok' }, { point: [0, -1] }, { text: { unknown: 'OK' } }]) {
    assert.equal(StepSchema.safeParse({ ...step, ...data }).success, false)
  }
  assert.equal(
    ScenarioSchema.safeParse({
      id: '小屏',
      width: 320,
      height: 240,
      steps: [{ ...step, point: [320, 20] }],
    }).success,
    false,
  )
})

test('回放可以等到列表任一项出现，但不猜测要点击哪一项', browserOnly, async (t) => {
  const { site, root } = await sandbox(t)
  await writeFile(
    join(site, 'index.html'),
    `<button class="level" hidden>template</button>
    <button id="start" onclick="setTimeout(()=>document.querySelector('main').hidden=false,90)">Start</button>
    <main hidden><button class="level" id="one">1</button><button class="level">2</button></main>`,
  )
  const browser = new Browser(channel, false)
  t.after(() => browser.close())
  const scene = ScenarioSchema.parse({
    id: '关卡',
    width: 640,
    height: 400,
    steps: [
      {
        id: '打开',
        click: '#start',
        wait_for: '.level',
        guarded: true,
        delay_ms: 0,
        probes: { first: '#one' },
      },
      { id: '选择', click: '.level', guarded: true },
    ],
  })
  const result = await browser.replay(site, scene, join(root, 'list'))
  assert.equal(result.frames.length, 1)
  assert.equal(result.frames[0].probes.first.visible, true)
  assert.match(result.errors.join(' '), /选择.*自动试玩只操作/)
})

test('长按与组合按键必须配对释放，拖动仅限同一画布，条件出现后再采样', browserOnly, async (t) => {
  const { site, root } = await sandbox(t)
  await writeFile(
    join(site, 'index.html'),
    `<canvas width="220" height="160"></canvas><script>
    const down = new Set()
    let combo = false, dragging = false, moved = false
    document.onkeydown = e => { down.add(e.code); combo ||= down.has('ArrowRight') && down.has('Space') }
    document.onkeyup = e => down.delete(e.code)
    document.onmousedown = () => dragging = true
    document.onmousemove = e => { if(dragging && e.clientX > 120) moved = true }
    document.onmouseup = () => {
      dragging = false
      setTimeout(() => document.querySelector('canvas').id = 'done', 90)
    }
    window.readState = () => ({ combo, down: down.size, moved, dragging, done: !!document.querySelector('#done') })
  </script>`,
  )
  const browser = new Browser(channel, false)
  t.after(() => browser.close())
  const scene = ScenarioSchema.parse({
    id: '操作',
    width: 320,
    height: 240,
    state: 'readState',
    steps: [
      { id: '组合', key: 'ArrowRight', with_keys: ['Space'], hold_ms: 80, guarded: true, delay_ms: 0 },
      {
        id: '滑动',
        point: [30, 50],
        drag_to: [170, 50],
        hold_ms: 80,
        guarded: true,
        delay_ms: 0,
        wait_for: '#done',
      },
    ],
  })
  const result = await browser.replay(site, scene, join(root, 'first'))
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.frames[1].state, { combo: true, down: 0, moved: true, dragging: false, done: true })
  const blocked = await browser.replay(
    site,
    {
      ...scene,
      steps: [{ ...scene.steps[1], drag_to: [285, 100] }],
    },
    join(root, 'blocked'),
  )
  assert.match(blocked.errors.join(' '), /同一块/)
  for (const input of [
    { key: 'Ctrl', hold_ms: 40 },
    { key: 'a', with_keys: ['A'], hold_ms: 20 },
    { key: 'Space', hold_ms: 3000 },
    { point: [1, 1], drag_to: [2, 2] },
    { key: 'Space', with_keys: ['a'] },
    { key: 'Alt+F4', guarded: true },
  ])
    assert.equal(StepSchema.safeParse({ id: 'invalid', ...input }).success, false)
})

test('允许本地静态文件，拒绝外部 origin、越界、硬链接和跳转目录', async (t) => {
  const { site, root } = await sandbox(t)
  const base = 'http://127.0.0.1:8147/'
  await writeFile(join(site, 'index.html'), '')
  assert.equal(await asset(site, base + '?a=1'), join(site, 'index.html'))
  await writeFile(join(root, 'private'), '')
  await link(join(root, 'private'), join(site, 'alias'))
  await symlink(root, join(site, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir')
  for (const path of ['../private', '%2e%2e%2fprivate', '..%5cprivate', 'alias', 'redirect/private', 'C:/']) {
    await assert.rejects(asset(site, base + path))
  }
  await assert.rejects(asset(site, 'https://example.invalid/file'))
})

test('实际按键与鼠标输入、颜色合成、状态重置、独立截图和录像', browserOnly, async (t) => {
  const { site, root } = await sandbox(t)
  await writeFile(
    join(site, 'index.html'),
    `<meta charset="utf-8"><title>检查</title><link rel="stylesheet" href="ui.css">
    <button id="ok" onclick="this.textContent=++n">Run</button>
    <input value="non-public"><canvas width="10" height="10"></canvas>
    <script>let n=0;window.readState=()=>({n});window.onkeydown=e=>document.getElementById("ok").textContent=e.key;
    Object.defineProperty(window,"readGame",{get(){throw Error("getter")}})</script>`,
  )
  await writeFile(
    join(site, 'ui.css'),
    '#ok{display:block;width:90px;height:44px;background:#123;color:#abc}',
  )
  const browser = new Browser(channel, true)
  t.after(() => browser.close())
  await browser.check()
  const scenario = ScenarioSchema.parse({
    id: '检查',
    width: 480,
    height: 320,
    state: 'readState',
    steps: [
      { id: '鼠标', point: [17, 18], probes: { ok: '#ok' }, expect: { n: 1 }, text: { ok: '1' } },
      { id: '键盘', key: 'ArrowUp', wait_for: '#ok', probes: { ok: '#ok' }, text: { ok: 'ArrowUp' } },
      { id: '定位', click: '#ok', expect: { n: 2 } },
    ],
  })
  const found = await browser.inspect(site, scenario, root)
  assert.deepEqual(found.errors, [])
  assert.equal(found.title, '检查')
  assert.deepEqual(found.state_candidates, ['readState'])
  assert.equal(found.controls[0]!.selector, '#ok')
  assert.equal(found.canvases.length, 1)
  assert.ok(!JSON.stringify(found).includes('non-public'))
  for (const name of ['a', 'b']) {
    const output = join(root, name)
    const result = await browser.replay(site, scenario, output)
    assert.deepEqual(result.errors, [])
    const first = result.frames[0]!
    assert.equal(first.probes.ok!.color, '#aabbcc')
    assert.equal(first.probes.ok!.background, '#112233')
    assert.equal(first.image, '01.png')
    assert.ok(result.timing_ms && result.duration_ms > first.time_ms)
    assert.equal((await readFile(join(output, first.image))).toString('hex', 0, 4), '89504e47')
    assert.ok(result.video)
    assert.equal((await readFile(join(output, result.video))).toString('hex', 0, 4), '1a45dfa3')
  }
})

test('额外探索本地游戏菜单，以新控件为准，不触发在线入口', browserOnly, async (t) => {
  const { site, root } = await sandbox(t)
  await writeFile(
    join(site, 'index.html'),
    [
      '<meta charset="utf-8"><button id="online" onclick="throw Error()">1v1 联机</button>',
      '<button disabled id="locked" onclick="throw Error()">单人</button>',
      '<button id="solo" onclick="this.hidden=true;blocked.style.display=\'block\';nextBtn.hidden=false">1v1 对战</button>',
      '<button id="blocked" style="pointer-events:none;display:none">购买</button>',
      '<button hidden id="nextBtn" onclick="this.hidden=true;back.hidden=false">训练</button>',
      '<button hidden id="back">返回</button>',
    ].join(''),
  )
  const browser = new Browser(channel, false)
  t.after(() => browser.close())
  const view = ScenarioSchema.parse({ id: '探索', width: 480, height: 320, steps: [{ id: '观察' }] })
  const result = await browser.inspect(site, view, root)
  await browser.explore(site, view, root, result)
  assert.deepEqual(
    result.route?.steps.map((s) => [s.selector, s.target]),
    [
      ['#solo', '#nextBtn'],
      ['#nextBtn', '#back'],
    ],
  )
  assert.ok((await readFile(join(root, 'explore.png'))).length)
  const live = await previewGame(site, view, channel!, true)
  try {
    await live.page.locator('#solo').click()
    assert.ok(await live.page.isVisible('#nextBtn'))
    assert.equal(await live.page.evaluate(() => navigator.onLine), false)
  } finally {
    await live.close()
  }
})

test(
  '本地卡片的 DOM0 点击可发现和复测，但不能点击装饰、联机、付费或混有表单的卡片',
  browserOnly,
  async (t) => {
    const { site, root } = await sandbox(t)
    await writeFile(
      join(site, 'index.html'),
      `<meta charset="utf-8">
    <div style="cursor:pointer" id="decoration">装饰</div>
    <div onclick="throw Error()" id="network">开始对战 · 联机</div>
    <div role="button" id="paid"><span>购买</span></div>
    <div data-action="local" id="mixed">其他<input value="no"></div>
    <div id="local"><h3>玩家 vs 电脑</h3><p>练习</p></div>
    <button id="playfield" hidden>下一回合</button>
    <script>
      const local = document.querySelector('#local')
      local.onclick = () => {local.hidden=true;document.querySelector('#playfield').hidden=false}
      window.readState=()=>({playing:local.hidden})
    </script>`,
    )
    const browser = new Browser(channel, false)
    t.after(() => browser.close())
    const scene = (id: string) =>
      ScenarioSchema.parse({
        id,
        state: 'readState',
        width: 600,
        height: 420,
        steps: [{ id: '开始', click: '#' + id, guarded: true }],
      })
    const view = scene('local')
    const discovery = await browser.inspect(site, view, root)
    assert.ok(discovery.controls.some((c) => c.selector === '#local' && c.ready))
    assert.ok(!discovery.controls.some((c) => c.selector === '#decoration'))
    await browser.explore(site, view, root, discovery)
    assert.equal(discovery.route?.steps[0].target, '#playfield')
    const local = await browser.replay(site, view, join(root, 'local'))
    assert.deepEqual(local.errors, [])
    assert.equal(local.frames[0].state.playing, true)
    for (const id of ['network', 'mixed', 'paid', 'decoration']) {
      const run = await browser.replay(site, scene(id), join(root, id))
      assert.match(run.errors.join(' '), /自动试玩只操作/)
    }
  },
)

test('Canvas 的显式标记和两种 JSON 状态源只在指定时读取，采样不泄露输入值', browserOnly, async (t) => {
  const { site, root } = await sandbox(t)
  await writeFile(
    join(site, 'index.html'),
    `<meta charset="utf-8"><input value="private-value">
    <canvas id="arena" data-ge-scene="Menu" data-ge-component="Board" data-ge-state='{"score":0}'></canvas>
    <script>
      let score=0
      arena.onclick=()=>{score++;arena.dataset.geScene="Round";arena.dataset.geState=JSON.stringify({score})}
      window.render_game_to_text=()=>JSON.stringify({score})
    </script>`,
  )
  const b = new Browser(channel, false)
  t.after(() => b.close())
  const scenario = ScenarioSchema.parse({
    id: '游戏',
    width: 480,
    height: 320,
    steps: [{ id: '入场' }, { id: '开局', click: '#arena' }],
  })
  const info = await b.inspect(site, scenario, root)
  assert.equal(info.world?.scene, 'Menu')
  assert.ok(info.state_candidates.includes('@dom') && info.state_candidates.includes('render_game_to_text'))
  assert.ok(!JSON.stringify(info).includes('private-value'))
  const target = { scenario: '游戏', step: '开局', key: '*', metric: 'scene', op: 'eq', value: 'Round' }
  const component = { ...target, key: 'Board', metric: 'component', op: 'gte', value: 1 }
  const criteria = CriteriaSchema.parse({ visual: false, targets: [target, component] })
  assert.throws(() => CriteriaSchema.parse({ visual: false, targets: [{ ...component, op: 'eq' }] }))
  for (const state of [null, 'render_game_to_text', '@dom']) {
    const c = await b.replay(site, { ...scenario, state }, join(root, state ?? 'no-hook'))
    assert.deepEqual(c.errors, [])
    const change = observeStep(c, 1)!
    assert.equal(change.previousScene, 'Menu')
    assert.equal(change.scene, 'Round')
    assert.equal(change.changed, state ? 1 : 0)
    assert.deepEqual(c.frames[1].state, state ? { score: 1 } : {})
    assert.deepEqual(
      measurements(criteria, [c]).map((m) => m.passed),
      [1, 1],
    )
  }
})

test('整屏可行性不明但有纯装饰区时，自动模式可独立试用插画，拒绝不写入保留版', browserOnly, async (t) => {
  const { site, root } = await sandbox(t)
  await writeFile(join(site, 'index.html'), '<style>body{background:teal}</style><button>Play</button>')
  const out = join(root, 'out')
  const browser = new Browser(channel, false)
  t.after(() => browser.close())
  const ws = await Workspace.create(site, out)
  await ws.snapshot()
  const recipe = ProjectSchema.parse({
    name: '画面',
    goal: '重构',
    style: { name: '森林', rules: ['绿色背景'], brief: '树影' },
    editable: ['index.html'],
    scenarios: [{ id: '首屏', width: 640, height: 360, steps: [{ id: '观察' }] }],
  })
  await browser.inspect(site, recipe.scenarios[0], out)
  const unused = async (): Promise<never> => {
    throw Error('unexpected call')
  }
  const art = new ArtDirector(
    {
      imageMode: 'auto',
      profile: { visualScope: 'large', values: {}, instructions: [] },
      log() {},
      report: unused,
      model: {
        direct: unused,
        review: unused,
        propose: unused,
        async concept() {
          await writeFile(join(out, 'concept.png'), await readFile(join(out, 'start.png')))
          await writeFile(
            join(out, 'concept.json'),
            JSON.stringify({
              accepted: false,
              image: 'concept.png',
              illustration: { x: 500, y: 0, width: 500, height: 1000 },
              checks: [
                ...['原作辨识度', '完整构图与交互区', '关键信息和状态可读性', '风格卡与玩家偏好'].map(
                  (criterion) => ({ criterion, verdict: 'pass' }),
                ),
                { criterion: '现有资源可落地性', verdict: 'unknown' },
              ],
            }),
          )
          return null
        },
      },
    },
    ws,
    browser,
    false,
  )
  await art.prepare(recipe, '重构', { requested: true })
  assert.equal(art.blocked, undefined)
  const name = recipe.style.artwork!
  assert.match(name, /^ge-art-[a-f0-9]{64}\.webp$/)
  const edits = [{ path: 'index.html', before: 'teal', after: 'url(' + name + ')' }]
  await ws.trial(edits, async (trial) => {
    assert.deepEqual((await browser.inspect(trial, recipe.scenarios[0], join(root, 'verify'))).errors, [])
    return false
  })
  await assert.rejects(realpath(join(ws.root, name)))
  await ws.trial(edits, async () => true)
  assert.deepEqual(await readFile(join(ws.root, name)), await readFile(join(out, name)))
  const next = await Workspace.create(ws.root, join(root, 'next'))
  await next.snapshot()
  assert.equal(await restoreArtwork(next, out, name), name)
  await assert.rejects(realpath(join(site, name)))
})

test('外部请求与 WebSocket 被拒绝；未接入状态读口时仍可断言 DOM', browserOnly, async (t) => {
  const { site, root } = await sandbox(t)
  await writeFile(
    join(site, 'index.html'),
    `<img src="https://example.invalid/external">
    <script>new WebSocket('wss://example.invalid/socket')</script><span>OK</span>`,
  )
  const browser = new Browser(channel, false)
  t.after(() => browser.close())
  const result = await browser.replay(
    site,
    ScenarioSchema.parse({
      id: '离线',
      width: 480,
      height: 320,
      steps: [{ id: '检查', probes: { text: 'span' }, text: { text: 'wrong' } }],
    }),
    root,
  )
  assert.deepEqual(result.frames[0]?.state, {})
  assert.equal(result.video, null)
  for (const part of ['禁止外部请求', '禁止 WebSocket', 'wrong']) {
    assert.ok(
      result.errors.some((e) => e.includes(part)),
      JSON.stringify(result.errors),
    )
  }
})

test('中途停止会打断回放，不会形成伪通过的结果', browserOnly, async (t) => {
  const { site, root } = await sandbox(t)
  await writeFile(join(site, 'index.html'), '<div>OK</div>')
  const controller = new AbortController()
  const browser = new Browser(channel, false, controller.signal)
  t.after(() => browser.close())
  await browser.check()
  const task = browser.replay(
    site,
    ScenarioSchema.parse({
      id: '停止',
      width: 480,
      height: 320,
      steps: [{ id: '等待', delay_ms: 6000 }],
    }),
    root,
  )
  setTimeout(() => controller.abort(), 200)
  await assert.rejects(task, { name: 'AbortError' })
})
