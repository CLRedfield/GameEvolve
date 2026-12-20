import { pairedFindings } from './review.js'
import type { Evidence } from './contracts.js'
import { measurements, type Criteria } from './criteria.js'

type Comparison = (left: Evidence, right: Evidence) => Promise<'left' | 'right' | 'tie' | 'dispute'>

export function visualChoice(inspection: Evidence) {
  const { preference, loss } = inspection.visual
  const paired = pairedFindings(inspection)
  if (inspection.issues.some((i) => i.probe === '证据') || paired?.dispute) return 'dispute'
  if (preference === 'best') return 'right'
  if (loss) return 'dispute'
  if (preference === 'candidate') return 'left'
  return preference === 'tie' && paired?.neutral ? 'tie' : 'dispute'
}

// Compare only independently verified finalists. No scalar score can trade a broken
// interaction for aesthetics. A mixed preference or non-transitive vote has no winner.
export async function winner(finalists: Evidence[], criteria: Criteria, compare: Comparison) {
  if (!finalists.length) return
  const results = finalists.map((item) => measurements(criteria, item.captures))
  const wins = finalists.map(() => 0)
  for (let a = 0; a < finalists.length; a++) {
    for (let b = a + 1; b < finalists.length; b++) {
      const votes = new Set<number>()
      criteria.targets.forEach((target, i) => {
        if (!target.prefer) return
        const x = results[a][i].mean,
          y = results[b][i].mean
        if (x === undefined || y === undefined || x === y) return
        votes.add(x < y === (target.prefer === 'min') ? a : b)
      })
      if (criteria.visual && votes.size < 2) {
        const result = await compare(finalists[a], finalists[b])
        if (result === 'dispute') continue
        if (result === 'left') votes.add(a)
        if (result === 'right') votes.add(b)
      }
      if (votes.size === 1) wins[[...votes][0]]++
    }
  }
  const index = wins.indexOf(finalists.length - 1)
  return index < 0 ? undefined : index
}
