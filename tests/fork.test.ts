import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { type Channel } from '../src/browser/index.js'
import { ProjectSchema } from '../src/core/contracts.js'
import { Workspace } from '../src/core/workspace.js'
import { archiveDigest, branchRun } from '../src/desktop/fork.js'
import type { Job } from '../src/desktop/shared.js'
import { Store } from '../src/desktop/store.js'
import { continueTask } from '../src/desktop/thread.js'
import { outputFor } from '../src/engine.js'
import { summary } from '../src/report/results.js'

const browser = process.env.GAMEEVOLVE_BROWSER as Channel | undefined
async function archive(t: TestContext) {
  const root = join(await realpath(tmpdir()), 'codex-' + randomUUID())
  const site = join(root, 'game')
  const output = outputFor(site)
  const expected = new Set([
    'game',
    '.gameevolve',
    'studio.json',
    basename(output),
    'index.html',
    'ui.css',
    'project.json',
    'run.json',
    'play',
    'evidence',
    'changes.patch',
    'round-0',
    'round-1',
    'round-1-repeat',
    '0',
    '01.png',
    'check.json',
  ])
  await mkdir(site, { recursive: true })
  t.after(async () => {
    assert.equal(await realpath(root), root)
    const verify = async (path: string) => {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        assert.ok(!entry.isSymbolicLink() && expected.has(entry.name), entry.name)
        if (entry.isDirectory()) await verify(join(path, entry.name))
      }
    }
    await verify(root)
    await rm(root, { recursive: true, maxRetries: 3 })
  })
  const html = '<link rel="stylesheet" href="ui.css"><button>Play</button>'
  await writeFile(join(site, 'index.html'), html)
  await writeFile(join(site, 'ui.css'), 'button{color:red}')
  const ws = await Workspace.create(site, output)
  await ws.snapshot()
  const project = ProjectSchema.parse({
    name: 'game',
    goal: '菜单',
    style: { name: '风格', brief: '简洁', rules: ['清晰'] },
    editable: ['ui.css'],
    scenarios: [{ id: '菜单', width: 640, height: 480, steps: [{ id: '观察' }] }],
  })
  const round = (index: number, decision: string, before: string, after: string) => ({
    index,
    decision,
    reason: '模拟',
    hypothesis: '颜色',
    refinement: after,
    errors: [] as string[],
    issues: [],
    edits: index ? [{ path: 'ui.css', before, after }] : [],
    captures: [
      {
        scenario: '菜单',
        errors: [],
        timing_ms: null,
        duration_ms: 100,
        video: null,
        frames: [{ step: '观察', image: '01.png', state: {}, probes: {}, time_ms: 10 }],
      },
    ],
  })
  const rounds = [
    round(0, 'baseline', '', ''),
    round(1, 'accepted', 'red', 'blue'),
    round(2, 'rejected', 'blue', 'orange'),
    round(3, 'rejected', 'blue', 'green'),
    round(4, 'accepted', 'blue', 'purple'),
  ]
  const save = async () => {
    await writeFile(join(output, 'project.json'), JSON.stringify(project))
    await writeFile(
      join(output, 'run.json'),
      JSON.stringify({
        source_sha256: ws.digest,
        rounds,
        best: 4,
        style: project.style,
        initial_style: project.style,
      }),
    )
  }
  await save()
  const parent: Job = {
    id: randomUUID(),
    task: { site, mode: 'pi', browser, goal: project.goal },
    output,
    status: 'partial',
    started: Date.now(),
    logs: [],
  }
  const next = () => {
    const dir = outputFor(site)
    expected.add(basename(dir))
    return dir
  }
  return { root, parent, project, rounds, save, expected, next }
}

test('撤回候选不能绕过硬检查、篡改历史、扩大编辑权限或使用已变化的输入', async (t) => {
  const { parent, rounds, project, save, next } = await archive(t)
  const attempt = () =>
    branchRun(parent, 3)(parent.task, next(), process.cwd(), new AbortController().signal, () => {})
  assert.equal((await summary(parent.output)).rounds[3].forkBlock, undefined)
  parent.archiveDigest = await archiveDigest(parent.output)
  rounds[3].errors.push('功能错误')
  await save()
  assert.ok((await summary(parent.output)).rounds[3].forkBlock)
  await assert.rejects(attempt, /已更改/)
  delete parent.archiveDigest
  await assert.rejects(attempt, /辨识错误/)
  rounds[3].errors.length = 0
  project.editable.push('index.html')
  await save()
  await assert.rejects(attempt, /范围已改变/)
  project.editable.pop()
  await save()
  await writeFile(join(parent.task.site, 'ui.css'), 'changed')
  await assert.rejects(attempt, /输入文件已变化/)
})

test(
  '人工分支只重放已采纳的前序和选中候选，保留旧版并可从新副本续跑',
  { skip: !browser && '设置 GAMEEVOLVE_BROWSER 运行本地分支复测' },
  async (t) => {
    const { root, parent, expected } = await archive(t)
    let finish!: (job: Job) => void
    const done = new Promise<Job>((resolve) => {
      finish = resolve
    })
    const store = new Store(root, process.cwd(), (j) => {
      if (j.ended) finish(j)
    })
    store.data.jobs.push(parent)
    store.data.prefs.localOnly = true
    assert.throws(() => store.fork(parent.id, 0))
    const child = store.fork(parent.id, 3)
    expected.add(basename(child.output))
    assert.throws(() => store.post(child.id, '禁止排队', 'followup'))
    const result = await done
    assert.equal(result.status, 'partial', result.logs.join('\n'))
    assert.equal((await summary(child.output)).rounds[1].decision, 'manual')
    assert.equal(await readFile(join(child.output, 'play', 'ui.css'), 'utf8'), 'button{color:green}')
    assert.equal(await readFile(join(parent.output, 'play', 'ui.css'), 'utf8'), 'button{color:red}')
    assert.equal(await readFile(join(parent.task.site, 'ui.css'), 'utf8'), 'button{color:red}')
    const config = JSON.parse(await readFile(join(child.output, 'project.json'), 'utf8'))
    assert.deepEqual(config.style.refinements, ['blue'])
    const restored = new Store(root, process.cwd(), () => {}).job(child.id)
    assert.equal(restored.forkRound, 3)
    assert.equal(restored.parent, parent.id)
    const next = continueTask(restored, '继续', { mode: 'local' }, store.data.prefs)
    assert.equal(next.site, join(child.output, 'play'))
    assert.equal(next.config, join(child.output, 'project.json'))
  },
)

test('同源比较中从较晚的备选开分支，不带入先提交的获胜方案', { skip: !browser }, async (t) => {
  const { parent, rounds, save, next } = await archive(t)
  // Both alternatives were authored against red, not against one another.
  Object.assign(rounds[3], {
    parent: 0,
    prototype: true,
    edits: [{ path: 'ui.css', before: 'red', after: 'green' }],
  })
  await save()
  parent.archiveDigest = await archiveDigest(parent.output)
  const child = next()
  const status = await branchRun(parent, 3)(
    parent.task,
    child,
    process.cwd(),
    new AbortController().signal,
    () => {},
  )
  assert.equal(status, 'partial')
  assert.equal(await readFile(join(child, 'play', 'ui.css'), 'utf8'), 'button{color:green}')
  const config = JSON.parse(await readFile(join(child, 'project.json'), 'utf8'))
  assert.deepEqual(config.style.refinements, [])
  assert.equal(await readFile(join(parent.task.site, 'ui.css'), 'utf8'), 'button{color:red}')
})
