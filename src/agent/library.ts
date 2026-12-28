import type { Project } from '../core/contracts.js'
import { kits, kitSource } from './kits.js'
import type { Production } from './production-schema.js'

// These are views over the saved project, never a parallel source of truth.
export function consult(project: Project, section: string, query = '', offset = 0) {
  const p = project.production
  const docs: Record<string, unknown> = {
    design: p?.design,
    decisions: { request: p?.request, decisions: p?.decisions },
    modules: p?.design.architecture,
    items: p?.design.items,
    studies: p?.design.studies,
    standards: p?.standards,
    evidence: p?.proofs,
    failures: p?.lessons,
    routes: project.scenarios,
    kit: query ? kitSource(query) : kits,
  }
  let content = docs[section]
  if (query && section !== 'kit' && Array.isArray(content)) {
    const q = query.toLowerCase()
    content = content.filter((row) => JSON.stringify(row).toLowerCase().includes(q))
  }
  const text = JSON.stringify(content ?? null)
  const page = text.slice(offset, offset + 4800)
  return {
    section,
    query,
    offset,
    page,
    nextOffset: offset + page.length < text.length ? offset + page.length : undefined,
  }
}

export function productView(p: Production, focus: string[]) {
  const { design: d } = p
  const stages = d.stages.filter((s) => focus.includes(s.id))
  const ids = new Set(stages.flatMap((s) => s.items))
  const modules = new Set(d.items.filter((i) => ids.has(i.id)).flatMap((i) => i.modules ?? []))
  const recent = p.proofs.at(-1)
  return {
    revision: p.revision,
    request: p.request,
    decisions: p.decisions.slice(-4).map((s) => s.slice(-600)),
    design: {
      title: d.title,
      vision: d.vision,
      loop: d.loop,
      progression: d.progression,
      controls: d.controls,
      duration: d.duration,
      audience: d.audience,
      presentation: d.presentation,
      systems: d.systems,
      stages,
      journeys: d.journeys.filter((j) => ids.has(j.item)),
      items: d.items.map((i) =>
        ids.has(i.id)
          ? { ...i, catalog: i.catalog?.slice(0, 12), catalogSize: i.catalog?.length }
          : [i.id, i.title, i.quantity, i.unit],
      ),
      studies: d.studies?.filter((s) => ids.has(s.item)),
      architecture: d.architecture && {
        choice: d.architecture.choice,
        modules: d.architecture.modules.map((m) => (modules.has(m.path) ? m : [m.path, m.kit])),
      },
    },
    standards: p.standards?.filter((s) => ids.has(s.item)),
    proofs: p.proofs.map((o) => ({ stage: o.stage, items: o.coverage.map((l) => l.item) })),
    measurements: recent?.measurements?.slice(-6),
    failures: p.lessons?.filter((l) => focus.includes(l.stage)).slice(-4),
    recentFailure: p.lessons?.at(-1),
    archive: '当前为工作摘要。consult 按 section、query、offset 取完整记录；改计划前读取 design。',
  }
}

export function compactRoutes(project: Project) {
  return project.scenarios.map((s) => ({
    id: s.id,
    state: s.state,
    path: s.path,
    seed: s.seed,
    steps: s.steps.map((step) => step.id),
  }))
}
