import type { Edit, Evidence, Project, Proposal } from './contracts.js'
import type { Sources } from './edits.js'
import { contrast, rgb } from './review.js'

/** Offline mode never invents tokens or tries to reformat a stylesheet. */
function replace(files: Sources, token: string, value: string): Edit | undefined {
  const css = new RegExp(
    '(?:^|[;{])\\s*(' + token + '\\s*:\\s*(#[0-9a-f]{6}|\\d+(?:\\.\\d+)?px)\\s*)(?=[;}])',
    'gmi',
  )
  const matches = Object.entries(files)
    .filter(([path]) => /\.css$/i.test(path))
    .flatMap(([path, text]) => [...text.matchAll(css)].map(([, before, old]) => ({ path, before, old })))
  if (matches.length !== 1) return
  const { path, before, old } = matches[0]
  if (
    !before.startsWith(token) ||
    old.startsWith('#') !== value.startsWith('#') ||
    old.toLowerCase() === value.toLowerCase()
  )
    return
  const index = before.lastIndexOf(old)
  return { path, before, after: before.slice(0, index) + value + before.slice(index + old.length) }
}

export function* suggestions(project: Project, best: Evidence, files: Sources): Generator<Proposal> {
  for (const check of project.checks) {
    const problems = new Set(best.issues.filter((i) => i.probe === check.probe).map((i) => i.kind))
    const { color_token, font_token, min_font } = check
    if (problems.has('contrast') && color_token && check.contrast) {
      const samples = best.captures.flatMap((c) => c.frames.map((f) => f.probes[check.probe])).filter(Boolean)
      const colors = check.colors.length ? check.colors : Object.values(project.style.palette)
      function distance(color: string) {
        return samples.reduce((total, p) => {
          const old = rgb(p.color)
          return total + rgb(color).reduce((sum, c, n) => sum + (c - old[n]) ** 2, 0)
        }, 0)
      }
      for (const color of [...colors].sort((a, b) => distance(a) - distance(b))) {
        if (!samples.every((p) => contrast(color, p.background) >= check.contrast!)) continue
        const edit = replace(files, color_token, color)
        if (edit)
          yield {
            hypothesis: check.probe + ' 改用风格卡内更易辨认的 ' + color,
            edits: [edit],
            refinement: color_token + ': ' + color,
          }
      }
    }
    if (problems.has('font') && font_token && min_font) {
      const size = Math.ceil(min_font) + 'px'
      const edit = replace(files, font_token, size)
      if (edit)
        yield {
          hypothesis: '将 ' + check.probe + ' 字号调整到 ' + size,
          edits: [edit],
          refinement: font_token + ': ' + size,
        }
    }
  }
}
