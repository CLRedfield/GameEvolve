import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { link, mkdir, readdir, realpath, rmdir, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { changeStats, parseRetained, previewPatch, retainedChanges } from '../src/core/changes.js'
import { conceptPreview, readPatch, summary } from '../src/report/results.js'

async function output(t: TestContext) {
  const dir = join(await realpath(tmpdir()), 'codex-' + randomUUID())
  await mkdir(dir)
  t.after(async () => {
    assert.equal(await realpath(dir), dir)
    for (const file of await readdir(dir)) {
      assert.ok(['run.json', 'changes.patch', 'concept.json', 'concept.png', 'alias'].includes(file))
      await unlink(join(dir, file))
    }
    await rmdir(dir)
  })
  return dir
}

test('保留统计只计原版与最终版的实际行差，兼容多文件、CRLF、无尾换行及类似补丁头的正文', () => {
  const old = { 'ui.css': 'A\r\n-- old\r\n', '目录/a b.js': 'one\ntwo', 'same.js': 'same' }
  const next = { ...old, 'ui.css': 'A\r\n++ new\r\nadded\r\n', '目录/a b.js': 'one\n' }
  const { patch, changes } = retainedChanges(old, next)
  assert.deepEqual(changes, {
    files: [
      { path: 'ui.css', added: 2, removed: 1 },
      { path: '目录/a b.js', added: 0, removed: 1 },
    ],
    added: 2,
    removed: 2,
  })
  assert.deepEqual(changeStats(old, old), { files: [], added: 0, removed: 0 })
  const restored = parseRetained(patch)
  assert.deepEqual(restored.changes, changes)
  const { files } = previewPatch(restored)
  assert.deepEqual(files[0].rows[2], { kind: '+', current: 2, text: '++ new' })
  assert.equal(files[1].rows.at(-1)?.kind, '\\')
  assert.throws(() => parseRetained(patch.replace('+++ b/ui.css', '+++ b/../ui.css')))
  const long = retainedChanges({ 'a.js': 'first' }, { 'a.js': 'x'.repeat(5000) + '\ny\n'.repeat(250) })
  const [file] = previewPatch(parseRetained(long.patch)).files
  assert.ok(file.truncated && file.rows.length <= 240 && file.rows.every((r) => r.text.length <= 1601))
  assert.equal(file.added, long.changes.added)
})

test('旧版从补丁恢复净统计，逐轮只返回去重文件名；按需读取源码并拒绝链接、超大补丁', async (t) => {
  const dir = await output(t)
  const edit = { path: 'ignored.css', before: 'private', after: 'private edit' }
  const run = {
    style: { name: '墨', brief: '灰阶', rules: [] },
    rounds: [
      { index: 1, decision: 'rejected', reason: '撤回', edits: [edit, edit], captures: [], issues: [] },
    ],
  }
  const { patch, changes } = retainedChanges({ 'a.js': 'private' }, { 'a.js': 'private next' })
  const path = join(dir, 'changes.patch')
  await writeFile(join(dir, 'run.json'), JSON.stringify(run))
  await writeFile(path, patch)
  const data = await summary(dir)
  assert.deepEqual(data.rounds[0].files, ['ignored.css'])
  assert.deepEqual(data.changes, changes)
  assert.ok(!JSON.stringify(data).includes('private'))
  assert.equal((await readPatch(dir)).files[0].rows[0].text, 'private')
  await truncate(path, 2 * 1024 * 1024 + 1)
  await assert.rejects(readPatch(dir))
  assert.equal((await summary(dir)).rounds.length, 1)
  await writeFile(path, patch)
  await link(path, join(dir, 'alias'))
  await assert.rejects(readPatch(dir))
})

test('示意图不论是否采纳均可检查，但必须是本次输出内 MIME 匹配的独立图片', async (t) => {
  const dir = await output(t)
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const path = join(dir, 'concept.png')
  const save = (image: string) =>
    writeFile(
      join(dir, 'concept.json'),
      JSON.stringify({
        image,
        provider: 'fake',
        model: 'test',
        accepted: false,
        reason: '未采纳',
        prompt: 'private prompt',
      }),
    )
  await writeFile(path, Buffer.from(png, 'base64'))
  await save('../concept.png')
  assert.equal(await conceptPreview(dir), null)
  await save('concept.png')
  assert.equal(await conceptPreview(dir), 'data:image/png;base64,' + png)
  const data = await summary(dir)
  assert.equal(data.concept?.hasImage, true)
  assert.ok(!JSON.stringify(data).includes('private'))
  await writeFile(path, 'not really a PNG')
  assert.equal(await conceptPreview(dir), null)
  await writeFile(path, Buffer.from(png, 'base64'))
  await link(path, join(dir, 'alias'))
  assert.equal(await conceptPreview(dir), null)
})
