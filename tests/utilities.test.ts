import assert from 'node:assert/strict'
import { checkedHome, dataLocation, layout, selectHome } from '../src/storage/layout.js'
import { describeUsage, Meter } from '../src/storage/meter.js'
import {
  indexInput,
  checkoutDigest,
  exportVersion,
  compactVersion,
  materializeVersion,
  pinFirstStage,
  sealVersion,
  storeBlob,
  objectFile,
  loadIndex,
} from '../src/storage/versions.js'
import { compareStages } from '../src/studio/stage-diff.js'
import { transfer, deliveryPlan } from '../src/storage/delivery.js'
import { acquire } from '../src/storage/runtime.js'
import { randomUUID, createHash } from 'node:crypto'
import { link, mkdir, readFile, readdir, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { ScenarioSchema } from '../src/browser/contracts.js'
import { test, type TestContext } from 'node:test'
import type { BrowserWindow } from 'electron'
import { defaults } from '../src/desktop/preferences.js'
import { exportSettings, importSettings, inspectData } from '../src/desktop/utilities.js'

async function sandbox(t: TestContext, allowed: string[]) {
  const root = join(await realpath(tmpdir()), 'codex-' + randomUUID())
  await mkdir(root)
  t.after(async () => {
    assert.equal(await realpath(root), root)
    assert.ok((await readdir(root)).every((name) => allowed.includes(name)))
    await rm(root, { recursive: true, maxRetries: 3 })
  })
  return root
}

test('资料库切换只建立新位置，不合并其他目录；显式位置优先、拒绝盘根', async (t) => {
  const root = await sandbox(t, ['GameEvolve', 'profile', 'existing'])
  const original = { ...process.env }
  try {
    process.env.LOCALAPPDATA = root
    delete process.env.GAMEEVOLVE_HOME
    const selected = join(root, 'profile')
    await selectHome(selected)
    assert.deepEqual(dataLocation(), { home: selected, source: 'preference' })
    await mkdir(join(root, 'existing'))
    await assert.rejects(selectHome(join(root, 'existing')), /已存在/)
    process.env.GAMEEVOLVE_HOME = join(root, 'temporary')
    assert.equal(dataLocation().source, 'environment')
    await assert.rejects(selectHome(selected), /GAMEEVOLVE_HOME/)
    assert.throws(() => checkedHome(parse(root).root))
    assert.throws(() => checkedHome('relative'))
  } finally {
    for (const name of ['LOCALAPPDATA', 'GAMEEVOLVE_HOME']) {
      if (original[name] === undefined) delete process.env[name]
      else process.env[name] = original[name]
    }
  }
})

test('用量回执与请求分开计数；缓存和输出不重复计算，未知价格不算免费', () => {
  const meter = new Meter(2)
  const usage = {
    input: 10,
    output: 6,
    reasoning: 3,
    cacheRead: 5,
    cacheWrite: 2,
    totalTokens: 23,
    cost: { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }
  meter.consume()
  const initial = meter.snapshot()
  meter.record(usage)
  meter.consume()
  meter.record({ ...usage, totalTokens: 0 })
  assert.throws(meter.consume, /上限/)
  assert.equal(initial.calls, 1)
  assert.equal(meter.remaining(), 0)
  assert.equal(meter.snapshot().priced, 0)
  assert.match(describeUsage(meter.snapshot()), /23 tokens（1 次有统计）/)
  meter.record({ ...usage, cost: { ...usage.cost, total: 0.024 } })
  assert.match(describeUsage(meter.snapshot()), /46 tokens · 参考 \$0.0240（1 次有价格）/)
})

test('占用统计合并重复目录与硬链接，不跟随跨目录链接', async (t) => {
  const root = await sandbox(t, ['app', 'output', 'other'])
  const app = join(root, 'app'),
    out = join(root, 'output'),
    other = join(root, 'other')
  for (const dir of [app, out, other]) await mkdir(dir)
  await writeFile(join(app, 'studio.json'), '{}')
  await writeFile(join(out, 'report'), 'abcd')
  await link(join(out, 'report'), join(app, 'same'))
  await writeFile(join(other, 'ignored'), 'not included')
  const expected = { bytes: 6, folders: 1, partial: false }
  assert.deepEqual(await inspectData(app, [out, out]), expected)
  const alias = join(out, 'redirect')
  await symlink(other, alias, process.platform === 'win32' ? 'junction' : 'dir')
  try {
    assert.deepEqual(await inspectData(app, [out, alias]), { ...expected, partial: true })
  } finally {
    await unlink(alias)
  }
  assert.deepEqual(await inspectData(app, [out, join(root, 'missing')]), { ...expected, partial: true })
})

test('仅导出偏好，导入不套用默认值，拒绝未知版本、超大文件和硬链接', async (t) => {
  const root = await sandbox(t, ['preferences.json', 'alias.json'])
  const path = join(root, 'preferences.json')
  // Only replace the native picker. Exercise real atomic writes and bounded reads.
  const stub =
    'const path = ' +
    JSON.stringify(path) +
    '; export const dialog = {' +
    'showSaveDialog:async()=>({filePath:path}),showOpenDialog:async()=>({filePaths:[path]})}'
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'electron')
        return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true }
      return next(name, context)
    },
  })
  t.after(() => hooks.deregister())
  const win = {} as BrowserWindow
  await exportSettings(win, defaults)
  const saved = JSON.parse(await readFile(path, 'utf8'))
  assert.deepEqual(saved, { app: 'GameEvolve', version: 1, preferences: defaults })
  await exportSettings(win, { ...defaults, selectedModel: 'api-aabbcc123456:private-model' })
  assert.equal(JSON.parse(await readFile(path, 'utf8')).preferences.selectedModel, '')
  await assert.rejects(exportSettings(win, { ...defaults, apiKey: 'private' }))
  await writeFile(path, JSON.stringify({ ...saved, preferences: { theme: 'dark' } }))
  assert.deepEqual(await importSettings(win), { theme: 'dark' })
  for (const bad of ['{', JSON.stringify({ ...saved, version: 2 }), 'x'.repeat(300_000)]) {
    await writeFile(path, bad)
    await assert.rejects(importSettings(win))
  }
  await exportSettings(win, defaults)
  await link(path, join(root, 'alias.json'))
  await assert.rejects(importSettings(win))
  await assert.rejects(exportSettings(win, defaults))
})

async function versionFixture(t: TestContext) {
  const root = await sandbox(t, ['app', 'site', 'exports'])
  const paths = layout(join(root, 'app'))
  const site = join(root, 'site')
  const output = join(paths.runs, 'version')
  const play = join(output, 'play')
  await mkdir(play, { recursive: true })
  await mkdir(site)
  const names = ['main.css', 'theme.css']
  for (const path of [...names, 'index.html']) {
    const text = path.endsWith('.css') ? 'old' : 'page'
    for (const dir of [site, play]) await writeFile(join(dir, path), text)
  }
  const input = await indexInput(play, output, [...names, 'index.html'], undefined, paths)
  for (const name of names) await writeFile(join(play, name), 'new')
  const edits = new Map(names.map((name) => [name, createHash('sha256').update('new').digest('hex')]))
  const { before, after } = await sealVersion(paths, output, edits, input)
  return { root, site, paths, output, play, names, before, after, edits, input }
}

test('首个可玩快照独立归档且不可覆盖', async (t) => {
  const { output, before, after } = await versionFixture(t)
  const scenario = ScenarioSchema.parse({ id: 'entry', width: 600, height: 400, steps: [{ id: 'start' }] })
  await pinFirstStage(output, after, scenario)
  await assert.rejects(pinFirstStage(output, before, scenario))
  assert.deepEqual(await loadIndex(join(output, 'first'), 'play'), after)
})

test('制作阶段逐行比较封存对象，拒绝被换过的起点', async (t) => {
  const { output, paths, before, after, play } = await versionFixture(t)
  const scenario = ScenarioSchema.parse({ id: 'entry', width: 600, height: 400, steps: [{ id: 'start' }] })
  await pinFirstStage(output, before, scenario)
  await writeFile(join(play, 'theme.css'), 'external')
  const start = { output: join(output, 'first'), digest: checkoutDigest(before) }
  const end = { output, digest: checkoutDigest(after) }
  const net = await compareStages(paths, start, end)
  assert.deepEqual(
    net.files.map((f) => [f.path, f.added, f.removed]),
    [
      ['main.css', 1, 1],
      ['theme.css', 1, 1],
    ],
  )
  await assert.rejects(compareStages(paths, { ...start, digest: end.digest }, end), /保存点已变化/)
})

test('导出独立工程只读已验收快照，不覆盖工作副本、原工程或旧导出；损坏对象不发布', async (t) => {
  const { root, site, paths, play, output, after } = await versionFixture(t)
  const parent = join(root, 'exports')
  await mkdir(parent)
  await writeFile(join(play, 'main.css'), 'external')
  await writeFile(join(output, 'notes.txt'), '仅供工作区')
  await assert.rejects(
    exportVersion(paths, output, site, parent, undefined, '0'.repeat(64)),
    /封存版本已变化/,
  )
  assert.deepEqual(await readdir(parent), [])
  await assert.rejects(exportVersion(paths, output, site, site), /原工程/)
  await assert.rejects(exportVersion(paths, output, site, paths.runs), /数据目录/)
  const exportOne = () => exportVersion(paths, output, site, parent)
  const first = await exportOne()
  assert.deepEqual((await readdir(first)).sort(), ['index.html', 'main.css', 'theme.css'])
  assert.equal(await readFile(join(first, 'main.css'), 'utf8'), 'new')
  await writeFile(join(first, 'main.css'), 'my work')
  const second = await exportOne()
  assert.notEqual(first, second)
  for (const [p, text] of [
    [first, 'my work'],
    [second, 'new'],
    [play, 'external'],
    [site, 'old'],
  ])
    assert.equal(await readFile(join(p, 'main.css'), 'utf8'), text)
  await writeFile(objectFile(paths, after.get('main.css')!), 'bad')
  await assert.rejects(exportOne(), /校验失败/)
  assert.equal((await readdir(parent)).length, 2)
})

test('版本按内容去重；不归档外部修改；重建校验对象，不与副本共享可写链接', async (t) => {
  const { paths, output, play, after, edits, input } = await versionFixture(t)
  assert.equal(
    (await readdir(paths.objects, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).length,
    3,
  )
  const name = join(play, 'main.css')
  await writeFile(name, 'local change')
  await assert.rejects(sealVersion(paths, output, edits, input), /验收后/)
  await assert.rejects(compactVersion(paths, play), /外部改动/)
  assert.equal(await readFile(name, 'utf8'), 'local change')
  await writeFile(name, 'new')
  await writeFile(join(play, 'other.txt'), 'untracked')
  assert.equal(await compactVersion(paths, play), false)
  await unlink(join(play, 'other.txt'))
  assert.equal(await compactVersion(paths, play), true)
  await Promise.all([materializeVersion(play, undefined, paths), materializeVersion(play, undefined, paths)])
  assert.equal(await readFile(name, 'utf8'), 'new')
  const blob = objectFile(paths, after.get('main.css')!)
  await writeFile(name, 'edited')
  assert.equal(await readFile(blob, 'utf8'), 'new')
  await writeFile(name, 'new')
  await compactVersion(paths, play)
  await writeFile(blob, 'bad')
  await assert.rejects(materializeVersion(play, undefined, paths), /校验失败/)
  await assert.rejects(realpath(play))
  await writeFile(
    join(output, 'input.snapshot.json'),
    JSON.stringify({ format: 1, files: [['../outside', after.get('main.css')]] }),
  )
  await assert.rejects(loadIndex(output, 'input'))
})

test('两文件写回先整体预检；撤销也保留外部修改；中断后仅恢复已写入项', async (t) => {
  const { paths, site, output, before, after, names } = await versionFixture(t)
  const plan = deliveryPlan(before, after)
  const [one, two] = names.map((n) => join(site, n))
  const apply = (undo = false) => transfer(paths, site, output, plan, undo, () => {})
  await writeFile(two, 'concurrent')
  await assert.rejects(apply(), /外部修改/)
  assert.equal(await readFile(one, 'utf8'), 'old')
  await writeFile(two, 'old')
  await apply()
  assert.equal(plan.state, 'applied')
  await writeFile(two, 'manual')
  await assert.rejects(apply(true), /外部修改/)
  assert.equal(await readFile(one, 'utf8'), 'new')
  await writeFile(two, 'new')
  await apply(true)
  assert.equal(await readFile(two, 'utf8'), 'old')
  assert.equal(plan.state, 'restored')
  assert.deepEqual(deliveryPlan(after, after, plan).files, plan.files)
  plan.state = 'applying'
  await writeFile(one, 'new')
  await apply(true)
  assert.equal(await readFile(one, 'utf8'), 'old')
  assert.deepEqual((await readdir(site)).sort(), ['index.html', ...names])
  assert.throws(() => deliveryPlan(before, after, plan), /起点/)
})

test('采纳与撤销覆盖整套原画和代码，遇到同名、并发修改、提交失败都不丢文件', async (t) => {
  const { paths, site, output, before, after } = await versionFixture(t)
  const art = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')
  const id = createHash('sha256').update(art).digest('hex')
  const name = 'ge-art-' + id + '.webp'
  const file = join(site, name)
  const css = join(site, 'main.css')
  await writeFile(join(output, name), art)
  await storeBlob(paths, join(output, name), id)
  assert.ok(deliveryPlan(before, new Map(after).set('custom.webp', id)).blocked)
  assert.ok(deliveryPlan(before, new Map(after).set('lib.js', id)).blocked)
  after.set(name, id)
  const plan = deliveryPlan(before, after)
  assert.deepEqual(plan.files[0], { path: name, before: null, after: id })
  const reloaded = new Map([...after.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  assert.deepEqual(deliveryPlan(reloaded, reloaded, plan).files, plan.files)
  assert.throws(() => deliveryPlan(new Map(reloaded).set('index.html', id), reloaded, plan), /起点/)
  const apply = (undo = false, save = () => {}) => transfer(paths, site, output, plan, undo, save)
  await writeFile(file, art)
  await assert.rejects(apply(), /同名/)
  assert.equal(await readFile(css, 'utf8'), 'old')
  await unlink(file)
  await assert.rejects(
    apply(false, () => {
      throw Error('无法保存恢复记录')
    }),
    /恢复记录/,
  )
  assert.equal(plan.state, 'ready')
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  assert.equal(await readFile(css, 'utf8'), 'old')
  await assert.rejects(
    apply(false, () => {
      if (plan.state === 'applied') throw Error('提交失败')
    }),
    /提交失败/,
  )
  assert.equal(plan.state, 'ready')
  assert.equal(await readFile(css, 'utf8'), 'old')
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  await apply()
  assert.deepEqual(await readFile(file), art)
  assert.equal(await readFile(css, 'utf8'), 'new')
  await writeFile(file, 'editor')
  await assert.rejects(apply(true), /外部修改/)
  assert.equal(await readFile(file, 'utf8'), 'editor')
  assert.equal(await readFile(css, 'utf8'), 'new')
  await writeFile(file, art)
  await apply(true)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  assert.equal(await readFile(css, 'utf8'), 'old')
  await apply()
  await apply(true)
  assert.equal(plan.state, 'restored')
})

test('桌面与命令行共用的任务锁拒绝并发，释放后可重入', async (t) => {
  const root = await sandbox(t, [])
  const release = await acquire(root)
  try {
    await assert.rejects(acquire(root), /已有任务/)
  } finally {
    await release()
  }
  await (
    await acquire(root)
  )()
})
