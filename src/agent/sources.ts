import { agentFileLimit, type Workspace } from '../core/workspace.js'
import type { Sources } from '../core/edits.js'
import { sourceSignals } from '../core/signals.js'
import { search } from './evidence.js'

// Discover names up front, open on demand. Never put the entire project into a prompt.
export class ProjectSources {
  private cache = new Map<string, string>()
  private bytes = 0
  constructor(private ws: Workspace) {}
  list(files: Sources) {
    return this.ws.catalog
      .slice(0, 300)
      .map((path) => ({ path, length: files[path]?.length ?? this.cache.get(path)?.length }))
  }
  async read(path: string, files: Sources) {
    this.ws.checkCancelled()
    if (Object.hasOwn(files, path)) return files[path]
    if (!this.ws.autonomous) throw Error('路径不在授权清单中。')
    if (this.cache.has(path)) return this.cache.get(path)!
    const text = await this.ws.investigate(path)
    if (this.bytes + text.length <= 8_000_000) {
      this.cache.set(path, text)
      this.bytes += text.length
    }
    return text
  }
  async signals(files: Sources) {
    // Automatic projects start with no files selected for editing. Scan only
    // the approved catalog, with independent caps on files and bytes read.
    if (!this.ws.autonomous) return sourceSignals(files)
    const code: Sources = Object.create(null)
    const priority = (path: string) =>
      /(?:^|[/_.-])(?:game|state|player|level|main|index|score|controller)/i.test(path) ? 1 : 0
    const paths = this.ws.catalog.filter(
      (p) => /\.(?:cs|[cm]?[jt]sx?|html?)$/i.test(p) && !/[.]min[.]js$/i.test(p),
    )
    const ranked = [...paths.filter(priority), ...paths.filter((p) => !priority(p))]
    let remaining = 1_000_000
    for (const name of ranked.slice(0, 24)) {
      this.ws.checkCancelled()
      try {
        const content =
          files[name] ??
          this.cache.get(name) ??
          (await this.ws.investigate(name, Math.min(remaining, 150000)))
        code[name] = content
        remaining -= Buffer.byteLength(content)
        if (remaining <= 0) break
      } catch {
        this.ws.checkCancelled()
      }
    }
    return sourceSignals(code)
  }
  async search(query: string, files: Sources, offset = 0) {
    if (!this.ws.autonomous) return { hits: search(files, query) }
    const hits: ReturnType<typeof search> = []
    const needle = query.toLowerCase()
    const paths = this.ws.catalog.filter((p) => p.toLowerCase().includes(needle)).slice(0, 40)
    let inspected = 0,
      bytes = 0,
      unreadable = 0
    for (const path of this.ws.catalog.slice(offset)) {
      this.ws.checkCancelled()
      if (hits.length >= 16 || bytes >= 24_000_000 || inspected >= 1000) break
      inspected++
      try {
        const text = await this.read(path, files)
        bytes += text.length
        hits.push(...search({ [path]: text }, query).slice(0, 16 - hits.length))
      } catch {
        this.ws.checkCancelled()
        unreadable++
      }
    }
    const total = this.ws.catalog.length
    return {
      paths,
      hits,
      inspected,
      total,
      unreadable,
      nextOffset: offset + inspected < total ? offset + inspected : undefined,
    }
  }

  async resolve(paths: string[] | undefined, files: Sources) {
    if (!this.ws.autonomous) return files
    const names = [
      ...new Set(paths?.length ? paths : Object.keys(files).length ? Object.keys(files) : this.ws.catalog),
    ]
    if (names.length > 64) throw Error('请在 experiment.files 指定最多 64 个待编辑文件，先用 search 定位。')
    const selected: Sources = {}
    let length = 0
    for (const path of names) {
      const body = await this.read(path, files)
      if ((length += Buffer.byteLength(body)) > agentFileLimit) throw Error('候选文件过大，请缩小范围。')
      selected[path] = body
    }
    return selected
  }
}
