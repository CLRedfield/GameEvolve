import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Browser, ScenarioSchema, type Channel } from '../src/browser/index.js'
import { execute, ProjectSchema, type Model } from '../src/core/index.js'
import { InvalidEdit, patch } from '../src/core/edits.js'
import { interactionErrors, layoutChanged } from '../src/core/interaction.js'
import { measure } from '../src/core/criteria.js'
import { evaluate } from '../src/core/review.js'
import { Workspace } from '../src/core/workspace.js'

async function sandbox(t: TestContext) {
  const root = join(await realpath(tmpdir()), 'codex-' + randomUUID())
  const site = join(root, 'site')
  await mkdir(site, { recursive: true })
  t.after(async () => {
    assert.equal(await realpath(root), root)
    const entries = await readdir(root, { withFileTypes: true, recursive: true })
    const expected = [
      'site',
      'auto',
      'explicit',
      'empty',
      'play',
      'game ui',
      'index.html',
      'ui.css',
      'app.js',
      '01.png',
      '02.png',
      'config.json',
      'out',
      'project.json',
      'run.json',
      'discovery.json',
      'start.png',
      'changes.patch',
      'evidence',
      'repeat',
      '0',
      'check.json',
      'round-0',
      'round-1',
      'round-2',
      'round-3',
      'round-4',
      'round-1-repeat',
      'round-4-repeat',
    ]
    assert.ok(entries.every((e) => !e.isSymbolicLink() && expected.includes(e.name)))
    await rm(root, { recursive: true, maxRetries: 3 })
  })
  return { root, site }
}

const rewrite = (path: string, after: string) => ({ path, before: '', after })

test('整文件替换仅限中大档，不混用同文件操作，不能越权或清空文件', () => {
  const files = { 'ui.css': 'a{}', 'index.html': '<p>Hi</p>' }
  const css = rewrite('ui.css', 'b{}')
  const part = { ...css, before: 'a', after: 'c' }
  assert.throws(() => patch(files, [css]), InvalidEdit)
  assert.deepEqual(patch(files, [css], true), { 'ui.css': css.after })
  assert.deepEqual(patch(files, [part], false), { 'ui.css': 'c{}' })
  for (const invalid of [
    [css, css],
    [css, part],
    [part, css],
    [{ ...css, before: ' ' }],
    [rewrite('ui.css', 'a{}')],
    [rewrite('index.html', '  ')],
    [rewrite('../ui.css', 'new')],
  ]) {
    assert.throws(() => patch(files, invalid, true), InvalidEdit)
  }
})

test('大档自动选 CSS 与当前入口；显式白名单优先，跨文件试改同进同退', async (t) => {
  const { root, site } = await sandbox(t)
  const page = 'game ui/index.html'
  const entry = '/game%20ui/?lang=zh#start'
  await mkdir(join(site, 'game ui'))
  await writeFile(join(site, page), 'before')
  await writeFile(join(site, 'index.html'), 'other')
  await writeFile(join(site, 'ui.css'), 'a{}')
  await writeFile(join(site, 'app.js'), 'let n=1')
  const auto = await Workspace.create(site, join(root, 'auto'), undefined, entry, undefined, 'large')
  const explicit = await Workspace.create(site, join(root, 'explicit'), ['ui.css'], entry, undefined, 'large')
  const empty = await Workspace.create(site, join(root, 'empty'), [], entry, undefined, 'large')
  assert.deepEqual(auto.editable, ['ui.css', page])
  assert.deepEqual(explicit.editable, ['ui.css'])
  assert.deepEqual(empty.editable, [])
  await auto.snapshot()
  await explicit.snapshot()
  const proposal = [rewrite('ui.css', 'b{}'), rewrite(page, 'after')]
  await assert.rejects(
    explicit.trial(proposal, async () => true),
    InvalidEdit,
  )
  await assert.rejects(
    auto.trial([rewrite('app.js', 'let n=2')], async () => true),
    InvalidEdit,
  )
  const original = await auto.read()
  const rejected = await auto.trial(proposal, async (dir) => {
    assert.equal(await readFile(join(dir, page), 'utf8'), 'after')
    assert.equal(await readFile(join(dir, 'ui.css'), 'utf8'), 'b{}')
    return false
  })
  assert.equal(rejected, false)
  assert.deepEqual(await auto.read(), original)
  await auto.trial(proposal, async () => true)
  assert.deepEqual(await auto.read(), { 'ui.css': 'b{}', [page]: 'after' })
  assert.equal(await readFile(join(site, page), 'utf8'), 'before')
  assert.equal(await readFile(join(site, 'ui.css'), 'utf8'), 'a{}')
})

const channel = process.env.GAMEEVOLVE_BROWSER as Channel | undefined
const browserOnly = { skip: !channel && '设置 GAMEEVOLVE_BROWSER=chrome 运行重构实机回归' }

test('实机：允许可关闭弹窗防穿透，保留关闭后控件校验，区分可滚动列表与真正裁切', browserOnly, async (t) => {
  const { root, site } = await sandbox(t)
  const browser = new Browser(channel, false, undefined, true)
  t.after(() => browser.close())
  const scene = ScenarioSchema.parse({
    id: '对话框',
    width: 640,
    height: 400,
    steps: [
      {
        id: '打开',
        click: '#open',
        delay_ms: 0,
        probes: { list: '#list', below: '#below', cancel: '#cancel', turn: '#turn', play: '#play' },
      },
      { id: '返回', click: '#cancel', delay_ms: 0, probes: { turn: '#turn', play: '#play' } },
    ],
  })
  const html = `<style>.modal-bg{position:fixed;inset:80px 0 0;background:#eee}
    .modal{width:320px;margin:auto}#list{height:80px;overflow-y:auto}#list div{height:110px}</style>
    <button id="open" onclick="wrap.hidden=false">Open</button><button id="play">Play</button><span id="turn">Turn 1</span>
    <div class="modal-bg" id="wrap" hidden><div class="modal">
    <div id="list"><div>One</div><div id="below">Two</div></div>
    <button id="cancel" onclick="wrap.hidden=true">Cancel</button></div></div>`
  async function replay(html: string) {
    await writeFile(join(site, 'index.html'), html)
    const result = await browser.replay(site, scene, root)
    assert.deepEqual(result.errors, [])
    return result
  }
  const base = await replay(html)
  const full = html.replace('80px 0 0', '0')
  const fixed = await replay(full)
  const first = fixed.frames[0]
  assert.equal(first.probes.list.scrollable, true)
  assert.equal(first.probes.list.clipped, false)
  assert.equal(first.probes.below.clipped, true)
  assert.equal(measure({ metric: 'height', key: 'list' }, fixed, first), 80)
  assert.equal(measure({ metric: 'text', key: 'list' }, fixed, first), undefined)
  assert.equal(first.interaction?.controls.find((c) => c.hint === '#play')?.dialog, 'blocked')
  assert.equal(fixed.frames[1].interaction?.dismissedDialog, true)
  assert.deepEqual(interactionErrors([base], [fixed]), [])
  const project = ProjectSchema.parse({
    name: '弹窗',
    goal: '禁止穿透',
    style: { name: '桌面', brief: '保留', rules: ['保留按钮'] },
    scenarios: [scene],
    editable: [],
  })
  const problems = (sample: typeof fixed) =>
    evaluate(project, [sample], evaluate(project, [base]))
      .issues.filter((i) => i.kind === 'occluded')
      .map((i) => i.probe)
  assert.equal(first.probes.turn.occluded, true)
  assert.equal(first.probes.turn.behindDialog, true)
  assert.equal(measure({ metric: 'text', key: 'turn' }, fixed, first), undefined)
  assert.deepEqual(problems(fixed), ['play'])
  const changed = await replay(full.replace('wrap.hidden=true', 'wrap.hidden=true;turn.textContent=2'))
  assert.ok(problems(changed).includes('turn'))
  const unchecked = structuredClone(fixed)
  delete unchecked.frames[1].interaction?.dismissedDialog
  assert.ok(problems(unchecked).includes('turn'))
  project.checks.push({ probe: 'turn', min_font: 12, colors: [] })
  assert.ok(problems(fixed).includes('turn'))
  const cut = await replay(full.replace('overflow-y:auto', 'overflow-y:hidden'))
  assert.equal(cut.frames[0].probes.list.clipped, true)
  const incomplete = { ...fixed, frames: [first] }
  assert.match(interactionErrors([base], [incomplete]).join(' '), /#play/)
  const broken = await replay(
    full +
      '<script>document.querySelector("#cancel").addEventListener("click",()=>document.querySelector("#play").hidden=true)</script>',
  )
  assert.match(interactionErrors([base], [broken]).join(' '), /#play/)
})

test('真实输入前后保护操作入口，允许换层级、位置和文案；仅换色不算重构', browserOnly, async (t) => {
  const { root, site } = await sandbox(t)
  const browser = new Browser(channel, false, undefined, true)
  t.after(() => browser.close())
  const scenario = ScenarioSchema.parse({
    id: '菜单',
    width: 640,
    height: 400,
    state: 'readState',
    steps: [{ id: '进入', click: '#start', expect: { n: 1 }, delay_ms: 0 }],
  })
  const html = `<meta charset=utf-8><script>let n=0; window.readState=()=>({n})</script>
    <main><button id=start onclick="n++;this.parentElement.remove()">Start</button>
    <button id=prefs onclick="n=2">Preferences</button></main>
    <button id=exit onclick="n=0">Exit</button>`
  async function replay(content: string) {
    await writeFile(join(site, 'index.html'), content)
    const capture = await browser.replay(site, scenario, root)
    assert.deepEqual(capture.errors, [])
    return [capture]
  }
  const before = await replay(html)
  assert.ok(!JSON.stringify(before).includes('this.parentElement'))
  const redesign =
    '<style>nav { display:flex; margin:80px; gap:40px; }</style>' +
    html.replace('Start', '进入游戏').replace('Preferences', '<b>设置</b>').replaceAll('main>', 'nav>')
  const after = await replay(redesign)
  assert.deepEqual(interactionErrors(before, after), [])
  assert.equal(layoutChanged(before, after), true)
  assert.equal(layoutChanged(before, await replay('<style>body{background:blue}</style>' + html)), false)
  // The button center is still a good hit point even though 40% is off screen.
  const cut = await replay('<style>#exit{position:fixed;left:580px;width:100px;bottom:10px}</style>' + html)
  const ready = cut[0].frames[0].interaction?.controls.find((c) => c.hint === '#exit')
  assert.equal(ready?.ready, true)
  assert.equal(ready?.viewport, 'cut')
  assert.match(interactionErrors(before, cut).join(' '), /超出画面.*#exit/)
  assert.deepEqual(interactionErrors(cut, cut), [])
  const strip = await replay(
    html.replace(
      '<button id=exit',
      '<div style="position:fixed;left:580px;width:60px;overflow-x:auto"><button style="width:100px" id=exit',
    ) + '</div>',
  )
  assert.deepEqual(interactionErrors(before, strip), [])
  for (const [change, hint] of [
    [html.replace('id=prefs', 'id=prefs hidden'), '#prefs'],
    [html.replace('id=prefs', 'id=prefs disabled'), '#prefs'],
    [html.replace('n=2', ''), '#prefs'],
    [html.replace('id=exit', 'id=exit style="pointer-events:none"'), '#exit'],
    [html.replace('id=exit', 'id=exit style="position:absolute;left:200vw"'), '#exit'],
  ]) {
    const errors = interactionErrors(before, await replay(change))
    assert.ok(
      errors.some((e) => e.includes(hint)),
      JSON.stringify(errors),
    )
  }
})

test('纯画布不以 DOM 外框强判布局一致', browserOnly, async (t) => {
  const { root, site } = await sandbox(t)
  await writeFile(join(site, 'index.html'), '<canvas></canvas>')
  const browser = new Browser(channel, false, undefined, true)
  t.after(() => browser.close())
  const scene = ScenarioSchema.parse({ id: '画布', width: 500, height: 320, steps: [{ id: '启动' }] })
  const result = await browser.replay(site, scene, root)
  assert.deepEqual(result.errors, [])
  assert.equal(layoutChanged([result], [result]), undefined)
})

for (const setup of ['new', 'restricted', 'approved']) {
  const resumed = setup !== 'new'
  const granted = setup === 'approved'
  const title = granted
    ? '旧版经单独授权后仅增加入口 HTML，不修改旧配置，也不能换成任意文件'
    : resumed
      ? '旧配置大改只重订风格，不替换原回放与文件权限'
      : '无旧缺陷也大改：实机、布局和双顺序评审都通过才采纳'
  test(title, browserOnly, async (t) => {
    const { root, site } = await sandbox(t)
    const output = join(root, 'out')
    const config = resumed ? join(root, 'config.json') : undefined
    const html = `<link rel="stylesheet" href="ui.css"><script>let n=0;window.readState=()=>({n})</script>
      <button id=play onclick="n++">Play</button><button id=help onclick="n=0">Help</button>`
    const css = 'button{width:120px;height:48px}'
    const layout = css + ' body{display:grid;justify-content:center;gap:32px;padding:80px}'
    await writeFile(join(site, 'index.html'), html)
    await writeFile(join(site, 'ui.css'), css)
    await writeFile(join(site, 'app.js'), 'let ignored=1')
    const project = ProjectSchema.parse({
      name: '迭代',
      goal: '保持原版',
      editable: ['ui.css'],
      style: { name: '旧版', brief: '沿用', rules: ['不改构图'], version: 5 },
      scenarios: [
        {
          id: '主菜单',
          width: 640,
          height: 480,
          state: 'readState',
          steps: [{ id: '开始', click: '#play', probes: { start: '#play' }, expect: { n: 1 }, delay_ms: 0 }],
        },
      ],
      checks: [{ probe: 'start', min_target: 36 }],
    })
    if (config) await writeFile(config, JSON.stringify(project))

    let round = 0
    const reviewed: number[] = []
    const model: Model = {
      async configure() {
        return { visualScope: 'large', values: {}, instructions: [] }
      },
      async direct(_view, _discovery, _image, _goal, files) {
        assert.deepEqual(
          Object.keys(files).sort(),
          resumed && !granted ? ['ui.css'] : ['index.html', 'ui.css'],
        )
        const draft = structuredClone(project)
        draft.style.name = '重构'
        draft.style.rules = ['主操作居中']
        draft.editable = ['app.js']
        if (resumed) {
          draft.scenarios[0].steps[0].expect = { n: 99 }
          draft.checks = []
        }
        return draft
      },
      async review(_recipe, _out, evidence, best) {
        reviewed.push(round)
        if (best) evidence.visual = { preference: 'candidate', recomposed: resumed || round === 4 }
      },
      async propose(recipe, _out, _best, files) {
        assert.deepEqual(recipe.scenarios, project.scenarios)
        assert.deepEqual(recipe.checks, project.checks)
        assert.equal(recipe.style.name, '重构')
        assert.equal(files['ui.css'], css)
        if (resumed) assert.equal(recipe.style.version, 6)
        round++
        const edits = [rewrite('ui.css', layout)]
        if (!resumed) {
          assert.equal(files['index.html'], html)
          if (round === 1) edits[0] = rewrite('ui.css', css + ' body{background:blue}')
          if (round === 2) edits.push(rewrite('index.html', html.replace('id=help', 'id=help disabled')))
          if (round === 4) edits.push(rewrite('index.html', html.replace('Play', '<strong>Start</strong>')))
        }
        return { hypothesis: '重新排列操作入口', refinement: '', edits }
      },
    }
    if (granted)
      await assert.rejects(
        execute(
          { mode: 'pi', site, output, config, entryGrant: 'app.js' },
          { model, log() {}, async report() {} },
        ),
        /入口/,
      )
    const status = await execute(
      {
        mode: 'pi',
        site,
        output,
        config,
        goal: '重构 UI',
        entryGrant: granted ? 'index.html' : undefined,
        browser: channel,
        video: false,
        rounds: 4,
        patience: 4,
      },
      { model, imageMode: 'off', log() {}, async report() {} },
    )
    const saved = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
    if (granted) {
      assert.deepEqual(JSON.parse(await readFile(config!, 'utf8')).editable, ['ui.css'])
      assert.deepEqual(JSON.parse(await readFile(join(output, 'project.json'), 'utf8')).editable, [
        'ui.css',
        'index.html',
      ])
    }
    assert.equal(status, 'passed', saved.reason)
    assert.equal(saved.best, resumed ? 1 : 4)
    assert.deepEqual(reviewed, resumed ? [0, 1] : [0, 3, 4])
    if (!resumed) {
      assert.match(saved.rounds[1].reason, /实质重排/)
      assert.match(saved.rounds[2].reason, /#help/)
      assert.match(saved.rounds[3].reason, /双顺序/)
    }
    assert.equal(await readFile(join(output, 'play', 'ui.css'), 'utf8'), layout)
    assert.equal(
      await readFile(join(output, 'play', 'index.html'), 'utf8'),
      resumed ? html : html.replace('Play', '<strong>Start</strong>'),
    )
    assert.equal(await readFile(join(site, 'index.html'), 'utf8'), html)
  })
}
