import { createHash } from 'node:crypto'
import { productionBoard } from '../agent/production.js'
import { ProjectSchema, type Project } from '../core/contracts.js'
import { revisionRecord, revisionSchema, type Revision } from './changes.js'

// Only a user-confirmed new branch may change an acceptance statement.
// Never rewrite proof history, bypass the regular planner's preservation
// checks, or infer acceptance from a successful local baseline replay.
export function reviseProject(source: string, project: Project, change: Revision) {
  const input = revisionSchema.parse(change)
  if (!input.item) delete input.item
  const next = structuredClone(project)
  const production = next.production
  let label = '项目目标'
  let before = project.goal
  const recheck: string[] = []
  if (input.kind === 'goal') {
    if (input.item) throw Error('项目目标不接受内容 ID。')
    next.goal = input.after
  } else {
    const item = production?.design.items.find((c) => c.id === input.item)
    if (!production || !item) throw Error('未找到要修改的制作承诺。')
    productionBoard(production)
    label = item.title
    before = item.acceptance
    item.acceptance = input.after
    const stages = production.design.stages
    const stale = new Set(stages.filter((s) => s.items.includes(item.id)).map((s) => s.id))
    for (let prior = -1; prior !== stale.size; ) {
      prior = stale.size
      for (const s of stages) if (s.after.some((id) => stale.has(id))) stale.add(s.id)
    }
    for (const s of stages) if (stale.has(s.id)) recheck.push(s.title)
    production.proofs = production.proofs.filter((p) => !stale.has(p.stage))
  }
  if (input.after === before.trim()) throw Error('请填写与原要求不同的新内容。')
  if (production) {
    if (production.decisions.length >= 128) throw Error('决策记录已满，不能无痕丢弃原承诺。')
    production.revision++
    production.decisions.push('用户确认变更：' + label + ' → ' + input.after + '。原因：' + input.reason)
    productionBoard(production)
  }
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([project, input]))
    .digest('hex')
  const record = revisionRecord.parse({ input, label, before, recheck, source, fingerprint })
  return { project: ProjectSchema.parse(next), record }
}
