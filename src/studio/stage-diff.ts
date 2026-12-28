import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { structuredPatch, type StructuredPatch } from 'diff'
import { authorable, privateText } from '../adapters/project.js'
import { previewParts } from '../core/changes.js'
import { plainPath, type Layout } from '../storage/layout.js'
import { checkoutDigest, loadIndex, objectFile, type Index } from '../storage/versions.js'

export function changedFiles(before: Index, after: Index) {
  return [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k))
}

type Archive = { output: string; digest: string }
async function sealedIndex(archive: Archive) {
  const files = await loadIndex(archive.output, 'play')
  if (checkoutDigest(files) !== archive.digest) throw Error('保存点已变化，请重新核对。')
  return files
}

// Always compare the sealed bytes, not editable project folders or a sum
// of per-stage patches. Later revisions may have undone earlier edits.
export async function compareStages(paths: Layout, source: Archive, final: Archive) {
  const [before, after] = await Promise.all([sealedIndex(source), sealedIndex(final)])
  const names = changedFiles(before, after)
  let remaining = 4 * 1024 * 1024
  const text = async (id: string | undefined) => {
    if (!id) return ''
    const path = plainPath(objectFile(paths, id))
    const stat = await lstat(path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > remaining)
      throw Error('文件不适合内联对照，请分别查看阶段报告。')
    const bytes = await readFile(path)
    remaining -= bytes.length
    if (remaining < 0 || createHash('sha256').update(bytes).digest('hex') !== id)
      throw Error('保存点内容与实测摘要不符。')
    const data = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    if (privateText.test(data)) throw Error('内容疑似包含凭据，请在本地工程中核对。')
    return data
  }
  const parts: StructuredPatch[] = []
  let time = 900
  for (const name of names) {
    if (names.length > 64 || time <= 0 || !authorable('web', name))
      throw Error('改动较多或含非源文件，请分别查看阶段报告。')
    const a = await text(before.get(name)),
      b = await text(after.get(name))
    const start = performance.now()
    const part = structuredPatch('a/' + name, 'b/' + name, a, b, undefined, undefined, {
      timeout: Math.min(300, time),
      maxEditLength: 6000,
    })
    if (!part) throw Error('差异较大，请分别查看阶段报告。')
    time -= performance.now() - start
    parts.push(part)
  }
  return previewParts(parts)
}
