import { resolve } from 'node:path'
import type { Job } from './shared.js'
import type { Point } from '../core/quality.js'

function original(job: Job) {
  const path = resolve(job.originalSite ?? job.task.site)
  return process.platform === 'win32' ? path.toLowerCase() : path
}
function measured(job: Job) {
  return job.quality && job.checkpoint && ['passed', 'partial'].includes(job.status)
}
// Compare only the current project and matching measurements available by
// the selected job. All inputs are bounded desktop rows, never old run files.
export function trendFor(selected: Job, jobs: Job[]) {
  if (!measured(selected)) return
  const project = original(selected)
  const current = selected.quality!
  const rows: { id: string; time: number; point: Point }[] = []
  let different = 0
  for (const job of jobs) {
    if (job.started >= selected.started || !measured(job) || original(job) !== project) continue
    if (job.quality!.profile !== current.profile || job.task.browser !== selected.task.browser) {
      different++
      continue
    }
    rows.push({ id: job.id, time: job.started, point: job.quality!.retained })
  }
  return {
    history: rows.sort((a, b) => a.time - b.time).slice(-8),
    different,
    before: current.before,
    retained: current.retained,
  }
}
export type Trend = NonNullable<ReturnType<typeof trendFor>>
