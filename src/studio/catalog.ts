import { imageLimit, replaceable } from './artwork.js'
import { lstat, readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { privateText } from '../adapters/project.js'
import { servedPath, resourceReads } from '../browser/site.js'
import type { Project } from '../core/contracts.js'
import { verifyRepeat } from '../core/review.js'
import { batch } from '../storage/files.js'
import { checkoutDigest, type Index } from '../storage/versions.js'
import type { AssetKind, Asset, Catalog, Trace } from './assets.js'
import { doubleCheck, type TestSite } from './suite.js'

const types: [RegExp, AssetKind][] = [
  [/\.(png|jpe?g|webp|svg|avif|gif|bmp|ico)$/i, 'image'],
  [/\.(mp3|wav|ogg|mid|flac|aac|m4a|opus)$/i, 'sound'],
  [/\.(woff2?|ttf|otf|eot)$/i, 'font'],
  [/\.(webm|mp4|ogv|mov)$/i, 'video'],
  [/\.(gltf|glb|obj|fbx|atlas|ktx2?)$/i, 'model'],
]
function target(file: string, raw: string) {
  const value = raw.trim().split(/[?#]/, 1)[0]
  if (!value || value.startsWith('//') || value.includes(':')) return
  try {
    const path = decodeURIComponent(value)
    return posix.normalize(path.startsWith('/') ? path.slice(1) : posix.join(posix.dirname(file), path))
  } catch {
    return
  }
}
function link(asset: Asset, file: string, line: number) {
  if (asset.refs.at(-1)?.file === file && asset.refs.at(-1)?.line === line) return
  asset.references++
  if (asset.refs.length < 24) asset.refs.push({ file, line })
}

// This is a bounded literal index, not a JavaScript interpreter. Paths and
// line numbers only: source text never leaves the main process.
function scan(assets: Map<string, Asset>, file: string, text: string) {
  let line = 1,
    offset = 0
  const quoted = /["'`]([^"'\r\n`]{1,2048})["'`]|url\(\s*([^\s"'()]{1,2048})\s*\)/gi
  for (const m of text.matchAll(quoted)) {
    for (let i = offset; i < m.index; i++) if (text[i] === '\n') line++
    offset = m.index
    const value = m[1] ?? m[2]
    const path = target(file, value)
    if (path && assets.has(path)) link(assets.get(path)!, file, line)
    else if (value.includes(',') && /\s[\d.]+[wx](?:\s*,|$)/.test(value)) {
      for (const entry of value.split(',')) {
        const item = target(file, entry.trim().split(/\s/, 1)[0])
        if (item && assets.has(item)) link(assets.get(item)!, file, line)
      }
    }
  }
}

export function classify(index: Index) {
  const assets = new Map<string, Asset>()
  const files: string[] = []
  let count = 0,
    partial = false
  for (const [name, digest] of index) {
    if (privateText.test(name)) {
      partial = true
      continue
    }
    const kind = types.find(([p]) => p.test(name))?.[1]
    if (kind) {
      count++
      if (count <= 800)
        assets.set(name, {
          kind,
          name,
          digest,
          bytes: 0,
          replaceable: replaceable(name),
          refs: [],
          references: 0,
        })
      else partial = true
    }
    if (/\.(html?|css|m?js|ts|json|svg|atlas|gltf)$/i.test(name)) files.push(name)
  }
  return { assets, count, partial, files }
}

export async function catalog(
  site: string,
  index: Index,
  style: Project['style'],
  signal: AbortSignal,
): Promise<Catalog> {
  const source = classify(index)
  const { assets, files, count } = source
  let partial = source.partial
  await batch(
    [...assets.values()],
    async (asset) => {
      asset.bytes = (await lstat(await servedPath(site, asset.name))).size
      asset.replaceable &&= asset.bytes <= imageLimit
    },
    signal,
  )
  let available = 10 * 1024 * 1024
  if (files.length > 1000) partial = true
  for (const file of files.slice(0, 1000)) {
    signal.throwIfAborted()
    const path = await servedPath(site, file)
    const { size } = await lstat(path)
    if (size > available || size > 1024 * 1024) {
      partial = true
      continue
    }
    available -= size
    scan(assets, file, await readFile(path, 'utf8'))
  }
  const { name, brief, rules, palette, refinements } = style
  return {
    digest: checkoutDigest(index),
    assets: [...assets.values()],
    count,
    partial,
    style: {
      name,
      brief: brief.slice(0, 1500),
      rules: rules.slice(0, 24),
      palette: Object.fromEntries(Object.entries(palette).slice(0, 32)),
      refinements: refinements.slice(-10).map((s) => s.slice(0, 400)),
    },
  }
}

export async function traceAssets(
  settings: TestSite,
  digest: string,
  project: Project,
  assets: Set<string>,
): Promise<Trace> {
  const { first, second } = await doubleCheck(settings, project)
  const routes = project.scenarios.map((s, i) => {
    const a = first.captures[i],
      b = second.captures[i]
    const x = resourceReads.get(a) ?? new Set<string>()
    const y = resourceReads.get(b) ?? new Set<string>()
    const reads = [...assets].filter((p) => x.has(p) && y.has(p))
    const intermittent = [...assets].filter((p) => x.has(p) !== y.has(p))
    const stable =
      [a, b].every((c) => c && !c.errors.length && c.frames.length === s.steps.length) &&
      !verifyRepeat(
        { ...first, captures: [a], errors: [], issues: [] },
        { ...second, captures: [b], errors: [], issues: [] },
      ).length
    return { id: s.id, steps: a?.frames.length ?? 0, stable, reads, intermittent }
  })
  return { digest, time: Date.now(), routes }
}
