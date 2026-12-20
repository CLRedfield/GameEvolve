import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { link, mkdir, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { artifact, frame, summary, type ArtifactKind } from '../src/report/results.js'

const style = { name: '墨', brief: '灰阶', rules: ['留白'], reference: 'private.png' }
const png = Buffer.from('89504e470d0a1a0a', 'hex')
const url = 'data:image/png;base64,' + png.toString('base64')

async function sandbox(t: TestContext) {
  const root = join(await realpath(tmpdir()), 'codex-' + randomUUID())
  const output = join(root, 'result')
  await mkdir(output, { recursive: true })
  t.after(async () => {
    assert.equal(await realpath(root), root)
    await rm(root, { recursive: true, maxRetries: 3 })
  })
  return { root, output }
}

test('桌面只接收摘要和指定帧，排除源码、状态、模型推理及跨目录路径', async (t) => {
  const { output } = await sandbox(t)
  await writeFile(join(output, 'project.json'), JSON.stringify({ style }))
  await writeFile(join(output, 'start.png'), png)
  const first = await summary(output)
  assert.equal(first.has_start, true)
  assert.equal(first.has_config, true)
  assert.equal(first.style.name, '墨')
  assert.equal(await frame(output, -1, 0, 0), url)
  await assert.rejects(frame(output, -1, 1, 0))
  const name = 'evidence/round-0/0/01.png'
  const shot = {
    step: '观察',
    image: name,
    state: { private: 1 },
    world: { scene: 'Menu', nodes: [{ path: 'Menu/Play', components: ['Button'] }], truncated: false },
  }
  const record = {
    index: 0,
    reason: 'ok',
    decision: 'baseline',
    edits: ['private'],
    visual: { summary: '保留', private: true, previewFrame: { scene: 0, step: 0, private: true } },
    issues: [],
    captures: [{ scenario: '入口', frames: [shot] }],
  }
  await mkdir(join(output, 'evidence/round-0/0'), { recursive: true })
  await writeFile(join(output, name), png)
  const sample = { metric: 'state', key: 'distance', mean: 12, count: 1, passed: 1, value: 'private' }
  const measured = { baseline: [{ ...sample, mean: 10, passed: 0 }], retained: [sample] }
  const save = () =>
    writeFile(join(output, 'run.json'), JSON.stringify({ style, rounds: [record], measured }))
  await save()
  const result = await summary(output)
  assert.equal(result.rounds[0]?.summary, '保留')
  assert.equal(result.measured?.retained[0]?.mean, 12)
  assert.deepEqual(result.rounds[0]?.previewFrame, { scene: 0, step: 0 })
  assert.equal(JSON.stringify(result).includes('private'), false)
  assert.equal(result.rounds[0].captures[0].observations?.[0]?.fields, 1)
  assert.equal(await frame(output, 0, 0, 0), url)
  shot.image = name.replace('01.png', '02.png') // Same byte length, updated manifest.
  await save()
  await assert.rejects(frame(output, 0, 0, 0))
  shot.image = '../private.png'
  await save()
  await assert.rejects(frame(output, 0, 0, 0))
  await assert.rejects(frame(output, 0, 0, 0.5))
})

test('文案修复直接定位到达标的部署步骤；不误配不同回放或内部状态变化', async (t) => {
  const { output } = await sandbox(t)
  const issue = {
    scenario: '本地双人',
    step: '玩家1部署',
    probe: '按钮',
    kind: 'target:text',
    actual: '旧',
    target: '新',
    message: '文案',
  }
  const make = (index: number) => ({
    index,
    decision: index ? 'accepted' : 'baseline',
    parent: index ? 0 : undefined,
    reason: '回放通过',
    edits: [],
    issues: [] as (typeof issue)[],
    captures: [['主菜单'], ['单挑', '玩家1部署']].map((steps, scene) => ({
      scenario: scene ? '本地双人' : '入口',
      frames: steps.map((step, i) => ({ step, image: `evidence/round-${index}/${scene}/0${i + 1}.png` })),
    })),
  })
  const baseline = make(0),
    fixed = make(1)
  baseline.issues.push(issue)
  const location = async () => {
    await writeFile(join(output, 'run.json'), JSON.stringify({ style, best: 1, rounds: [baseline, fixed] }))
    return (await summary(output)).rounds[1].previewFrame
  }
  assert.deepEqual(await location(), { scene: 1, step: 1 })
  fixed.issues.push(issue)
  assert.equal(await location(), undefined)
  fixed.issues.pop()
  issue.kind = 'target:state'
  assert.equal(await location(), undefined)
  issue.kind = 'target:text'
  baseline.captures[1].frames[1].step = '另一个步骤'
  assert.equal(await location(), undefined)
})

test('修正提示失败时仍能看到未通过的首稿与失败原因', async (t) => {
  const { output } = await sandbox(t)
  const draft = {
    provider: 'pi',
    model: 'test',
    accepted: false,
    image: 'concept.png',
    reason: '未采纳',
    negatives: ['缺少资源证据'],
    prompt: '原提示词',
  }
  await writeFile(join(output, 'concept.png'), png)
  await writeFile(join(output, 'concept-first.json'), JSON.stringify(draft))
  await writeFile(join(output, 'concept.json'), JSON.stringify({ ...draft, image: null, reason: '提示失败' }))
  const { concept } = await summary(output)
  assert.equal(concept?.accepted, false)
  assert.equal(concept?.hasImage, true)
  assert.match(concept!.reason, /缺少资源证据.*提示失败/)
})

test('仅打开白名单文件，拒绝硬链接、目录链接、伪图像及超大清单', async (t) => {
  const { root, output } = await sandbox(t)
  const report = join(output, 'index.html')
  await writeFile(report, 'ok')
  assert.equal(await artifact(output, 'report'), report)
  await assert.rejects(artifact(output, 'toString' as ArtifactKind))
  await link(report, join(output, 'changes.patch'))
  await symlink(root, join(output, 'play'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(artifact(output, 'patch'))
  await assert.rejects(artifact(output, 'play'))
  await writeFile(join(output, 'start.png'), 'not a PNG')
  await assert.rejects(frame(output, -1, 0, 0))
  await writeFile(join(output, 'run.json'), '{')
  assert.ok((await summary(output)).error)
  await truncate(join(output, 'run.json'), 16 * 1024 * 1024 + 1)
  assert.ok((await summary(output)).error)
})
