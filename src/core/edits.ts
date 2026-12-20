import { retainedChanges } from './changes.js'
import type { Edit } from './contracts.js'

export type Sources = Record<string, string>
export class InvalidEdit extends Error {}

/** Match against one immutable source. An empty before means one whole-file edit, never an insert. */
export function patch(files: Sources, edits: Edit[], allowRewrite = false): Sources {
  if (!edits.length) throw new InvalidEdit('没有改动')
  const groups = new Map<string, { start: number; end: number; replacement: string }[]>()
  const rewrites = new Set<string>()
  for (const { path, before, after } of edits) {
    if (!Object.hasOwn(files, path)) throw new InvalidEdit('文件不在可编辑列表：' + path)
    const text = files[path]!
    const whole = before === '' && allowRewrite
    if (rewrites.has(path) || (whole && groups.has(path)))
      throw new InvalidEdit('整文件替换不能与同文件的其他编辑混用：' + path)
    if (whole) {
      rewrites.add(path)
      groups.set(path, [{ start: 0, end: text.length, replacement: after }])
      continue
    }
    if (!before.trim() || before === after) throw new InvalidEdit('空或无效的替换：' + path)
    const start = text.indexOf(before)
    if (start < 0 || text.indexOf(before, start + 1) >= 0) {
      throw new InvalidEdit('替换片段未找到或不唯一：' + path)
    }
    const group = groups.get(path) ?? []
    group.push({ start, end: start + before.length, replacement: after })
    groups.set(path, group)
  }
  const changed: Sources = {}
  for (const [path, group] of groups) {
    let text = files[path]!,
      limit = text.length
    for (const { start, end, replacement } of group.sort((a, b) => b.start - a.start)) {
      if (end > limit) throw new InvalidEdit('替换区域重叠：' + path)
      text = text.slice(0, start) + replacement + text.slice(end)
      limit = start
    }
    if (!text.trim() || text === files[path]) throw new InvalidEdit('文件为空或没有变化：' + path)
    changed[path] = text
  }
  return changed
}

export function retainedPatch(original: Sources, current: Sources): string {
  return retainedChanges(original, current).patch
}
