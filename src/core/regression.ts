import { isDeepStrictEqual } from 'node:util'
import { sha256, batch } from '../storage/files.js'
import { resourceReads, servedPath } from '../browser/site.js'
import type { Capture, Scenario } from '../browser/contracts.js'
import type { Project } from './contracts.js'

// In-memory only. Captures point to immutable evidence in this same journey.
// Reuse requires the same two validated plays, input files, routes and rules.
function contract(p: Project) {
  return {
    scenarios: p.scenarios,
    checks: p.checks,
    proofs: p.production?.proofs,
    standards: p.production?.standards,
    design: p.production?.design,
  }
}
async function stamp(root: string, paths: string[], signal?: AbortSignal) {
  const hashes: string[] = []
  await batch(
    paths,
    async (path, i) => {
      hashes[i] = await sha256(await servedPath(root, path), signal)
    },
    signal,
  )
  return hashes
}

export class RegressionIndex {
  private constructor(
    private readonly spec: ReturnType<typeof contract>,
    readonly first: Capture[],
    readonly second: Capture[],
    private readonly paths: string[],
    private readonly hashes: string[],
  ) {}
  static async build(root: string, p: Project, first: Capture[], second: Capture[], signal?: AbortSignal) {
    const paths = new Set<string>()
    for (const c of [...first, ...second]) {
      const files = resourceReads.get(c)
      if (!files?.size || c.errors.length) return
      for (const file of files) paths.add(file)
    }
    if (paths.size > 512) return
    const names = [...paths].sort()
    return new RegressionIndex(
      structuredClone(contract(p)),
      first,
      second,
      names,
      await stamp(root, names, signal),
    )
  }
  async matches(root: string, p: Project, signal?: AbortSignal) {
    if (!isDeepStrictEqual(this.spec, contract(p))) return false
    try {
      return isDeepStrictEqual(this.hashes, await stamp(root, this.paths, signal))
    } catch {
      signal?.throwIfAborted()
      return false
    }
  }

  // Only disjoint deterministic routes may inherit both plays in an
  // intermediate build. Unknown assets and global changes invalidate all.
  unaffected(changed: string[], scenes: Scenario[]) {
    const dirty = new Set(changed.map((p) => p.toLowerCase()))
    if (!dirty.size || changed.some((p) => /\.(html?|ts|css)$/i.test(p))) return []
    const owners = this.first.map(
      (c, i) => new Set([...resourceReads.get(c)!, ...resourceReads.get(this.second[i])!]),
    )
    if (changed.some((path) => !owners.some((files) => files.has(path)))) return []
    const affected = new Set<string>()
    const design = this.spec.design
    const entries = new Set<string>()
    // Observed resources are a lower bound: also invalidate declared indirect
    // consumers (e.g. a hub that depends on a map reached by a different path).
    if (design) {
      const impacted = new Set<string>()
      let size = -1
      while (size !== dirty.size + impacted.size + entries.size) {
        size = dirty.size + impacted.size + entries.size
        for (const node of design.architecture?.modules ?? []) {
          if (node.needs?.some((p) => dirty.has(p.toLowerCase()))) dirty.add(node.path.toLowerCase())
        }
        for (const item of design.items) {
          if (
            item.modules?.some((p) => dirty.has(p.toLowerCase())) ||
            item.catalog?.some((e) => e.needs?.some((id) => entries.has(id)))
          ) {
            impacted.add(item.id)
            for (const entry of item.catalog ?? []) entries.add(entry.id)
          }
        }
      }
      for (const proof of this.spec.proofs ?? [])
        for (const link of proof.coverage) {
          if (impacted.has(link.item)) {
            for (const index of link.targets) affected.add(proof.criteria.targets[index].scenario)
          }
        }
    }
    return this.first.flatMap((c, i) => {
      const scene = scenes[i]
      if (
        affected.has(c.scenario) ||
        !scene?.seed ||
        !scene.state ||
        scene.id !== c.scenario ||
        !isDeepStrictEqual(scene, this.spec.scenarios[i])
      )
        return []
      for (const file of owners[i]) if (dirty.has(file.toLowerCase())) return []
      return [i]
    })
  }
}
