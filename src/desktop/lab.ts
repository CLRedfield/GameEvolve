import type { BrowserWindow } from 'electron'
import type { Expose } from './shared.js'
import type { Workshop } from './workshop.js'
import { labPlan } from '../studio/balance.js'
import { labOptions, runExperiment } from '../studio/trials.js'

export function registerLab(win: BrowserWindow, work: Workshop, expose: Expose) {
  expose('labOptions', async (id) => {
    const { project, job } = await work.source(id)
    return labOptions({ project, tours: job.tours })
  })
  expose('experiment', async (id, input) => {
    const parsed = labPlan.safeParse(input)
    if (!parsed.success) throw Error('请核对实验设置。' + parsed.error.issues[0].message)
    return work.run(id, async (run) => {
      const { project, digest, job, signal } = run
      const report = await runExperiment(
        run,
        digest,
        { project, tours: job.tours },
        parsed.data,
        (n, total) => {
          if (!win.isDestroyed()) win.webContents.send('ge:study-progress', id, n, total)
        },
      )
      signal.throwIfAborted()
      work.store.recordStudy(job, 'experiments', [report, ...(job.experiments ?? [])].slice(0, 5))
      return report
    })
  })
}
