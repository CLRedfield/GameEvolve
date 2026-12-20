import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { mkdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { defaults, refreshDraft, newTask, validatePrefs, withDefaults } from '../src/desktop/preferences.js'
import { recordTrial, suggestions, anonymous } from '../src/desktop/learning.js'
import { trendFor } from '../src/desktop/trends.js'
import type { Job } from '../src/desktop/shared.js'
import { Store, unchangedResume } from '../src/desktop/store.js'
import { digest } from '../src/storage/versions.js'
import { annotation, region } from '../src/annotation.js'
import { outputFor, TaskSchema } from '../src/engine.js'

test('自动技能必须跨项目、跨任务复现；旧记录不充当独立证明，传给规划器的统计没有标记', () => {
  const event = { engine: 'web', topic: 'state', method: 'logic', result: 'verified' } as const
  const a = recordTrial([event], [event, event, event], 'alpha')
  const b = recordTrial(a.experience, [event], 'alpha', a.learningSalt)
  assert.equal(suggestions(b.experience)[0].draft, undefined)
  assert.equal(suggestions(b.experience)[0].runs, 2)
  const c = recordTrial(b.experience, [event], 'beta', b.learningSalt)
  const suggestion = suggestions(c.experience)[0]
  assert.equal(suggestion.projects, 2)
  assert.equal(suggestion.draft?.name, 'tested-web-state-logic')
  assert.deepEqual(anonymous(c.experience), Array(6).fill(event))
  assert.equal(suggestions([...c.experience, { ...event, result: 'regressed' }])[0].draft, undefined)
  assert.equal(
    recordTrial(c.experience, Array(400).fill(event), 'beta', b.learningSalt).experience.length,
    384,
  )
})
test('版本趋势排除不同项目、未来、无保存点及不同验收范围，不需要读取历史目录', () => {
  const current = {
    started: 10,
    originalSite: 'one',
    task: { browser: 'chrome' },
    checkpoint: true,
    status: 'passed',
    quality: { profile: 'a', retained: { issues: 1 } },
  } as Job
  const earlier = { ...current, started: 5, id: 'same' }
  const result = trendFor(current, [
    current,
    earlier,
    { ...earlier, originalSite: 'another' },
    { ...earlier, checkpoint: false },
    { ...earlier, started: 12 },
    { ...earlier, quality: { ...earlier.quality!, profile: 'b' } },
  ])
  assert.deepEqual(
    result?.history.map((h) => h.id),
    ['same'],
  )
  assert.equal(result?.different, 1)
})
test('历史标注只允许离散版本和有效百分比区域，不能指定截图路径', () => {
  const label = region('abcdef01-2345', 2, 1, 3, { left: 10, top: 50, right: 60, bottom: 90 })
  const mark = annotation('聚焦这里 ' + label + ' 让按钮更易读')!
  assert.deepEqual([mark.key, mark.round, mark.scene, mark.step], ['abcdef01', 2, 1, 3])
  assert.throws(() => annotation(label + label))
  assert.throws(() => annotation(label.replace('90%', '150%')))
  assert.equal(annotation(label.replace('abcdef01', '../steps')), undefined)
})

test('连续从保留版本迭代不嵌套目录，非 GameEvolve 项目不误判为版本', () => {
  const site = join(tmpdir(), 'web', 'play')
  const base = join(tmpdir(), 'web', '.gameevolve')
  let next = site
  const seen = new Set<string>()
  for (let i = 0; i < 200; i++) {
    const output = outputFor(next)
    assert.equal(dirname(output), base)
    assert.ok(!seen.has(output))
    seen.add(output)
    next = join(output, 'play')
  }
  assert.equal(dirname(outputFor(join(base, 'draft', 'play'))), join(base, 'draft', '.gameevolve'))
})

test('连续中断后只认逐次核对过的原始保存点，不把外改、改过的分支或断链当成原工程', () => {
  const before = new Map([['index.html', 'ab'.repeat(32)]])
  const frozen = { digest: digest(before), site: true, config: false }
  const originalSite = join(tmpdir(), 'project')
  const root: Job = {
    id: 'first',
    threadId: 'first',
    originalSite,
    task: { mode: 'pi', site: originalSite },
    output: join(tmpdir(), 'one'),
    status: 'failed',
    checkpoint: true,
    frozen,
    changes: { files: [], added: 0, removed: 0 },
    logs: [],
    started: 0,
  }
  const next = (parent: Job, id: string): Job => ({
    ...root,
    id,
    parent: parent.id,
    output: join(tmpdir(), id),
    task: { mode: 'pi', site: join(parent.output, 'play') },
    frozen: { ...frozen, site: false },
    resumed: true,
    status: 'stopped',
  })
  const repeated = next(root, 'two')
  const job = next(repeated, 'three')
  const history = [job, repeated, root]
  assert.ok(unchangedResume([root], repeated, before))
  assert.ok(unchangedResume(history, job, before))
  assert.ok(!unchangedResume(history, job, new Map([['index.html', 'cd'.repeat(32)]])))
  assert.ok(!unchangedResume([repeated], job, before))
  assert.ok(!unchangedResume(history, { ...job, resumed: false }, before))
  for (const change of [
    { frozen: { ...frozen, digest: 'cd'.repeat(32) } },
    { changes: { files: [{ path: 'index.html', added: 1, removed: 1 }], added: 1, removed: 1 } },
    { originalSite: 'other' },
    { output: 'other' },
    { threadId: 'other' },
    { checkpoint: false },
    { forkRound: 1 },
  ])
    assert.ok(!unchangedResume([repeated, { ...root, ...change }], job, before))
})

test('桌面会话恢复后不显示假运行状态，不允许把记录指向无关目录', async () => {
  const root = join(tmpdir(), 'codex-' + randomUUID())
  await mkdir(root)
  try {
    const site = join(root, 'project')
    const store = new Store(root, root, () => {})
    const id = randomUUID()
    store.data.jobs.push({
      id,
      task: { mode: 'pi', site, goal: '统一风格' },
      output: outputFor(site),
      logs: [],
      status: 'running',
      started: Date.now(),
    })
    store.remember(site)
    const [rule] = store.lessons(id, { scope: 'project', title: '字体', detail: '桌面和移动端分开' })
    assert.deepEqual(store.lessons(), [])
    assert.throws(() => store.lessons(undefined, rule.id))
    const restored = new Store(root, root, () => {})
    assert.equal(restored.job(id).status, 'stopped')
    assert.equal(restored.active, false)
    assert.equal(restored.lessons(id)[0].id, rule.id)
    assert.deepEqual(restored.lessons(id, rule.id), [])
    assert.deepEqual(restored.data.sites, [site])
    restored.data.jobs[0].output = site
    assert.throws(() => restored.job(id), /可信/)
  } finally {
    await unlink(join(root, 'studio.json'))
    await rmdir(root)
  }
})

test('图像模型与提供方成对设置，配置续跑支持显式选择，关闭或本地模式不得生图', () => {
  const task = { mode: 'pi', site: 'site', goal: '统一风格', imageProvider: 'sample' }
  assert.equal(TaskSchema.safeParse(task).success, false)
  assert.equal(TaskSchema.safeParse({ ...task, imageModel: 'image' }).success, true)
  assert.equal(TaskSchema.safeParse({ ...task, imageModel: 'image', config: 'project.json' }).success, true)
  assert.equal(TaskSchema.safeParse({ ...task, imageModel: 'image', imageMode: 'off' }).success, false)
  assert.equal(TaskSchema.safeParse({ ...task, imageModel: 'image', mode: 'local' }).success, false)
})

test('旧版桌面主题、模型与项目列表可以迁移；新偏好独立保存且不泄露输出路径', async () => {
  const root = join(tmpdir(), 'codex-' + randomUUID())
  await mkdir(root)
  const file = join(root, 'studio.json')
  try {
    const site = join(root, 'web')
    await writeFile(
      file,
      JSON.stringify({ sites: [site], jobs: [], theme: 'dark', selectedModel: 'pi:test' }),
    )
    const store = new Store(root, root, () => {})
    assert.equal(store.data.prefs.theme, 'dark')
    assert.equal(store.data.prefs.confirmImage, false)
    assert.equal(store.data.prefs.selectedModel, 'pi:test')
    assert.deepEqual(store.data.sites, [site])
    const prefs = { ...store.data.prefs, rounds: 9, localOnly: true }
    store.preferences(prefs, root)
    const restored = new Store(root, root, () => {})
    assert.deepEqual(restored.data.prefs, prefs)
    assert.equal(restored.data.outputBase, root)
    assert.throws(() => restored.start({ site, mode: 'pi', goal: 'blocked' }), /仅本地/)
    assert.equal(restored.data.jobs.length, 0)
    assert.throws(() => restored.preferences({ ...prefs, rounds: -1 }))
    assert.deepEqual(restored.data.prefs, prefs)
    restored.clear('sites')
    assert.deepEqual(new Store(root, root, () => {}).data.sites, [])
  } finally {
    await unlink(file)
    await rmdir(root)
  }
})

test('偏好草稿只影响继承的默认值；续跑、已有项目配置及用户覆盖不被重置', () => {
  const p = validatePrefs({ rounds: 10, browser: 'msedge', uiSkill: false, artGuide: '高对比', maxP95Ms: 90 })
  const task = { ...newTask(defaults, 'web'), rounds: 1, goal: '调整反馈' }
  const draft = refreshDraft(task, defaults, p, false)
  assert.equal(draft.rounds, 1)
  assert.equal(draft.goal, task.goal)
  assert.equal(draft.browser, 'msedge')
  assert.deepEqual(refreshDraft(task, defaults, p, true), task)
  assert.equal(withDefaults(task, p).artGuide, p.artGuide)
  const replay = withDefaults({ mode: 'pi', site: 'web', config: 'existing.json' }, p)
  assert.equal(replay.uiSkill, false)
  assert.equal(replay.artGuide, undefined)
  assert.equal(replay.maxP95Ms, undefined)
  assert.equal(newTask({ ...p, localOnly: true }).mode, 'local')
  assert.throws(() => validatePrefs({ entry: '%2e%2e/elsewhere.html' }))
  assert.throws(() => validatePrefs({ token: 'unexpected' }))
})

test('更改输出位置后仍能打开先前实验，不接受其他位置的同名目录', async () => {
  const root = join(tmpdir(), 'codex-' + randomUUID())
  const site = join(root, 'web')
  const outputBase = join(root, 'chosen')
  const id = randomUUID()
  const store = new Store(root, root, () => {})
  try {
    const name = outputFor(site).split(/[\\/]/).pop()!
    const output = join(outputBase, '.gameevolve', name)
    store.data.jobs.push({
      id,
      task: { mode: 'init', site },
      started: 1,
      logs: [],
      status: 'passed',
      outputBase,
      output,
    })
    store.preferences(defaults)
    const restored = new Store(root, root, () => {})
    assert.equal(restored.job(id).output, output)
    restored.data.jobs[0].output = join(root, '.gameevolve', name)
    assert.throws(() => restored.job(id), /可信/)
  } finally {
    await unlink(join(root, 'studio.json'))
    await rmdir(root)
  }
})
