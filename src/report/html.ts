import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeAtomic } from '../core/workspace.js'
import { readConcept } from './results.js'

const digest = (text: string) => createHash('sha256').update(text).digest('base64')

// Source snippets belong in run.json and changes.patch, not in the shareable HTML.
function reportData(data: Record<string, unknown>) {
  const rounds = Array.isArray(data.rounds) ? data.rounds : []
  return JSON.stringify({
    ...data,
    rounds: rounds.map(({ edits = [], changes, ...round }) => ({
      ...round,
      files: [...new Set(edits.map((edit: { path: string }) => edit.path))],
    })),
  }).replaceAll('<', '\\u003c')
}

/** The portable report is self-contained except for local, relative evidence files. */
export async function writeReport(resources: string, output: string, data: Record<string, unknown>) {
  const read = async (extension: string) =>
    (await readFile(join(resources, 'report.' + extension), 'utf8')).replace(/\r\n?/g, '\n')
  const [template, js, css, mark, concept] = await Promise.all([
    read('html'),
    read('js'),
    read('css'),
    readFile(join(resources, 'mark.svg'), 'utf8'),
    readConcept(output),
  ])
  const parts: Record<string, string> = {
    js,
    css,
    mark,
    scriptHash: digest(js),
    styleHash: digest(css),
    data: reportData({ ...data, concept }),
  }
  const page = template.replace(/\/\* (scriptHash|styleHash|js|css|mark|data) \*\//g, (_, key) => parts[key])
  await writeAtomic(join(output, 'index.html'), page)
}
