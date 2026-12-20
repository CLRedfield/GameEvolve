import type { Edit } from '../core/contracts.js'
import { InvalidEdit, type Sources } from '../core/edits.js'
import { agentFileLimit } from '../core/workspace.js'

// Keep the full UTF-8 text in the workspace. Only the model's *view* is paged.
// Files fit smallest first so complete HTML and styles remain available even
// alongside a very large script. Offsets use the same units as read/search.
export function editorView(sources: Sources, limit = 56_000) {
  const entries = Object.entries(sources)
  const files: Sources = {}
  const partialFiles: Record<
    string,
    { length: number; nextOffset: number; tailOffset: number; tail: string }
  > = {}
  let remaining = limit
  for (const [i, [name, text]] of [...entries].sort((a, b) => a[1].length - b[1].length).entries()) {
    const share = Math.floor(remaining / (entries.length - i))
    if (text.length <= share) {
      files[name] = text
      remaining -= text.length
      continue
    }
    const head = Math.floor(share * 0.7)
    const tail = text.length - (share - head)
    files[name] = text.slice(0, head)
    partialFiles[name] = { length: text.length, nextOffset: head, tailOffset: tail, tail: text.slice(tail) }
    remaining -= share
  }
  // Preserve the selected order. In particular, the first file is not always the shortest.
  return { files: Object.fromEntries(entries.map(([name]) => [name, files[name]])), partialFiles }
}

export function checkSize(files: Sources) {
  if (Object.values(files).reduce((n, text) => n + Buffer.byteLength(text), 0) > agentFileLimit)
    throw new InvalidEdit('改后文件超出编辑容量，请拆分任务，优先只改需要的片段。')
}

// A two-character fix on a multi-megabyte working draft should not archive
// two full copies of the source. Find a unique exact window around the delta.
export function draftEdit(path: string, before: string, after: string): Edit {
  if (!before.trim()) return { path, before: '', after }
  const limit = Math.min(before.length, after.length)
  let prefix = 0,
    suffix = 0
  while (prefix < limit && before[prefix] === after[prefix]) prefix++
  while (suffix < limit - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix])
    suffix++
  for (let margin = 40; margin < Math.max(prefix, suffix); margin *= 2) {
    let start = Math.max(0, prefix - margin),
      tail = Math.max(0, suffix - margin)
    if (start && /[\r\uD800-\uDBFF]/.test(before[start - 1])) start--
    if (tail && /[\n\uDC00-\uDFFF]/.test(before[before.length - tail])) tail--
    const part = before.slice(start, before.length - tail)
    if (part.trim() && before.indexOf(part) === start && before.indexOf(part, start + 1) === -1)
      return { path, before: part, after: after.slice(start, after.length - tail) }
  }
  return { path, before, after }
}

// Resolve the model's compact locators into ordinary exact, auditable edits.
// No indentation guessing, fuzzy matching or writes to a "similar" file.
export function exactEdits(
  files: Sources,
  input: (Edit & { through?: string })[],
  partial: ReadonlySet<string>,
): Edit[] {
  return input.map(({ path, before, through, after }, index) => {
    const fail = (why: string): never => {
      throw new InvalidEdit('第 ' + (index + 1) + ' 处 · ' + path + '：' + why)
    }
    if (!Object.hasOwn(files, path)) fail('此文件不在本阶段编辑范围内。')
    const text = files[path]
    if (!before && (through || partial.has(path)))
      fail('不可整份替换只展示了片段的文件，请用 read / search 定位并分段改动。')
    const crlf = text.includes('\r\n') && !/(^|[^\r])\n/.test(text)
    const normalize = (s: string) => s.replace(/\r?\n/g, crlf ? '\r\n' : '\n')
    const locate = (raw: string, field: string) => {
      const part = text.includes(raw) ? raw : normalize(raw)
      const start = text.indexOf(part)
      if (start === -1) fail(field + ' 没有原样匹配。请先 search 较短的标识，按找到的正文重新提交。')
      const another = text.indexOf(part, start + 1)
      if (another !== -1)
        fail(field + ' 不唯一（字符位置 ' + start + '、' + another + '），请带上相邻的唯一片段。')
      return { part, start, end: start + part.length }
    }
    if (before) {
      const first = locate(before, 'before')
      before = first.part
      if (through !== undefined) {
        if (!before.trim() || !through.trim()) fail('范围两端必须是有意义的唯一片段。')
        const last = locate(through, 'through')
        if (last.start < first.end) fail('through 必须在 before 之后且不重叠。')
        before = text.slice(first.start, last.end)
      }
    }
    if (crlf || !text.includes('\r\n')) after = normalize(after)
    return { path, before, after }
  })
}
