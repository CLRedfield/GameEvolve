import { formatPatch, parsePatch, structuredPatch, type StructuredPatch } from 'diff'
import { z } from 'zod'
import type { Sources } from './edits.js'

// Paths below are labels only. They never become filenames in a filesystem call.
export const changedPath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !/[:\\\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(path) &&
      path.split('/').every((part) => !!part && part !== '.' && part !== '..'),
  )
const count = z.int().nonnegative()
const file = z.object({ path: changedPath, added: count, removed: count })
export const changeStatsSchema = z
  .object({
    files: z.array(file).max(64),
    added: count,
    removed: count,
  })
  .refine(
    ({ files, added, removed }) =>
      new Set(files.map((f) => f.path)).size === files.length &&
      added === files.reduce((total, f) => total + f.added, 0) &&
      removed === files.reduce((total, f) => total + f.removed, 0),
  )
export type ChangeStats = z.infer<typeof changeStatsSchema>
type Row = { kind: '+' | '-' | ' ' | '@' | '\\'; old?: number; current?: number; text: string }
export type PatchPreview = {
  files: (ChangeStats['files'][number] & { rows: Row[]; truncated: boolean })[]
}

function patches(original: Sources, current: Sources) {
  return Object.entries(original)
    .filter(([path, before]) => before !== current[path])
    .map(([path, before]) => structuredPatch('a/' + path, 'b/' + path, before, current[path]))
}

/** Count actual changed lines, not replacements, context, headers, or EOF markers. */
function stats(parts: StructuredPatch[]): ChangeStats {
  const totals: ChangeStats = { files: [], added: 0, removed: 0 }
  for (const part of parts) {
    let added = 0,
      removed = 0
    for (const hunk of part.hunks) {
      for (const line of hunk.lines) {
        if (line[0] === '+') added++
        if (line[0] === '-') removed++
      }
    }
    totals.files.push({ path: part.newFileName.slice(2), added, removed })
    totals.added += added
    totals.removed += removed
  }
  return totals
}

export function changeStats(original: Sources, current: Sources): ChangeStats {
  return stats(patches(original, current))
}

/** Compute the diff once and derive both the retained patch and the desktop totals from it. */
export function retainedChanges(original: Sources, current: Sources) {
  const parts = patches(original, current)
  return { changes: stats(parts), patch: parts.map((part) => formatPatch(part)).join('') }
}

/** Historical jobs have a unified diff but no recorded totals. Accept only our own patch shape. */
export function parseRetained(text: string) {
  let lines = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n' && ++lines > 40_000) throw new Error('补丁行数较多，请查看完整补丁')
  }
  const parts = parsePatch(text)
  const names = new Set<string>()
  for (const part of parts) {
    const name = part.newFileName?.slice(2)
    if (
      !changedPath.safeParse(name).success ||
      part.newFileName !== 'b/' + name ||
      part.oldFileName !== 'a/' + name ||
      names.has(name) ||
      !part.hunks.length ||
      names.size >= 64
    )
      throw new Error('补丁格式不受支持')
    names.add(name)
  }
  return { parts, changes: stats(parts) }
}

/** Nothing from a source file is included in job metadata. Only expand the requested patch. */
export function previewParts(parts: StructuredPatch[]) {
  return previewPatch({ parts, changes: stats(parts) })
}
export function previewPatch({ parts, changes }: ReturnType<typeof parseRetained>): PatchPreview {
  let remainingRows = 1400,
    remainingChars = 192 * 1024
  const files = parts.map((part, index) => {
    const rows: Row[] = []
    let truncated = false
    nextHunk: for (const hunk of part.hunks) {
      let old = hunk.oldStart,
        current = hunk.newStart
      if (rows.length && remainingRows > 1 && rows.length < 239) {
        rows.push({ kind: '@', text: '…' })
        remainingRows--
      } else if (rows.length) {
        truncated = true
        break
      }
      for (const line of hunk.lines) {
        if (remainingRows <= 0 || remainingChars <= 0 || rows.length >= 240) {
          truncated = true
          break nextHunk
        }
        const kind = line[0] as Row['kind']
        let text = kind === '\\' ? '文件末尾无换行' : line.slice(1).replace(/\r$/, '')
        const limit = Math.min(1600, remainingChars)
        if (text.length > limit) {
          text = text.slice(0, limit) + '…'
          truncated = true
        }
        const row: Row = { kind, text }
        if (kind === '-' || kind === ' ') row.old = old++
        if (kind === '+' || kind === ' ') row.current = current++
        rows.push(row)
        remainingRows--
        remainingChars -= text.length
      }
    }
    return { ...changes.files[index], rows, truncated }
  })
  return { files }
}
