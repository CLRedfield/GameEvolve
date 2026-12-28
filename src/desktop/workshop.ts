import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { identify, privateText } from '../adapters/project.js'
import { archivedProject } from '../studio/delivery.js'
import { registerProducer } from './producer-ipc.js'
import type { Project } from '../core/contracts.js'
import { recipeId } from '../core/recipe.js'
import { playable } from '../routes.js'
import { inside, storage, type Layout } from '../storage/layout.js'
import { resources } from '../storage/runtime.js'
import { isVersion, withVersion } from '../storage/versions.js'
import { registerArtStudio } from './art-studio.js'
import { registerLab } from './lab.js'
import { inspectGame } from '../studio/inspect.js'
import type { TestSite } from '../studio/suite.js'
import { Recorder } from '../studio/record.js'
import { verifyTour } from '../studio/replay.js'
import { scenarioFor, tourSchema, type SavedTour } from '../studio/tours.js'
import type { Expose, Job } from './shared.js'
import type { Store } from './store.js'
import { registerProjects } from './projects.js'

type Source = { job: Job; paths: Layout; project: Project }
export type Study = Source & TestSite & { digest: string }

// A single lease covers restoration, offline play and cleanup. Studies and
// normal tasks cannot race one another for a profile or a mutable checkout.
export class Workshop {
  private session?: { id: string; controller: AbortController }
  constructor(readonly store: Store) {}
  version(id: string) {
    const job = this.store.job(id)
    if (
      !storage ||
      !inside(storage.runs, job.output) ||
      !job.checkpoint ||
      !playable(job) ||
      !isVersion(storage, join(job.output, 'play')) ||
      job.status === 'running'
    )
      throw Error('请选一个已归档的可玩版本。')
    return { job, paths: storage }
  }
  async source(id: string): Promise<Source> {
    const { job, paths } = this.version(id)
    const project = await archivedProject(job.output)
    return { job, paths, project }
  }
  get active() {
    return !!this.session
  }
  cancel(id?: string) {
    if (this.session && (!id || this.session.id === id))
      this.session.controller.abort(Error('已取消本地检查。'))
  }
  run<T>(id: string, task: (study: Study) => Promise<T>) {
    return this.store.study(async () => {
      const controller = new AbortController()
      this.session = { id, controller }
      try {
        const source = await this.source(id)
        const { paths, job } = source
        return await resources(
          job.originalSite ?? job.task.site,
          this.store.data.prefs,
          controller.signal,
          () => {},
          (signal) =>
            withVersion(
              paths,
              job.output,
              async (site, digest) => {
                if ((await identify(site)).engine !== 'web') throw Error('此操作仅支持 Web 保留版。')
                const proof = job.producer?.proof
                if (
                  proof &&
                  (proof.id !== id || proof.digest !== digest || proof.recipe !== recipeId(source.project))
                )
                  throw Error('保存点或配置与制作验收记录不一致，不能沿用该次验收。')
                signal.throwIfAborted()
                return task({
                  ...source,
                  agreement: proof?.contract,
                  site,
                  digest,
                  signal,
                  temp: paths.temp,
                  channel: job.task.browser ?? 'chrome',
                })
              },
              signal,
            ),
        )
      } finally {
        this.session = undefined
      }
    })
  }
}

export function registerWorkshop(
  win: BrowserWindow,
  store: Store,
  expose: Expose,
  confirmUnity: (site: string, project?: string) => Promise<boolean>,
) {
  const workshop = new Workshop(store)
  registerProjects(win, workshop, expose, confirmUnity)
  registerLab(win, workshop, expose)
  registerArtStudio(win, workshop, expose)
  registerProducer(win, workshop, expose)
  let capture: { id: string; recorder: Recorder; finished: Promise<void>; error?: string } | undefined
  const close = () => {
    workshop.cancel()
    void capture?.recorder.stop()
  }
  win.once('closed', close)
  win.webContents.on('render-process-gone', close)
  expose('cancelStudy', async (id) => workshop.cancel(id))
  expose('inspect', async (id) =>
    workshop.run(id, async (run) => {
      const result = await inspectGame(run, run.project, run.digest)
      run.signal.throwIfAborted()
      store.recordStudy(run.job, 'inspection', result)
      return result
    }),
  )
  expose('tours', async (id) => {
    const { job, project } = await workshop.source(id)
    return {
      views: project.scenarios.map(({ id, width, height, state, seed }) => ({
        id,
        width,
        height,
        state,
        seed,
      })),
      tours: job.tours ?? [],
    }
  })
  expose('recordTour', async (id, command, view) => {
    if (command === 'start') {
      if (capture?.recorder.current.active || store.active) throw Error('已有正在进行的任务。')
      const recorder = new Recorder()
      const run: NonNullable<typeof capture> = { id, recorder, finished: Promise.resolve() }
      capture = run
      await new Promise<void>((ready, reject) => {
        run.finished = workshop
          .run(id, async ({ site, project, signal, job }) => {
            const scenario = project.scenarios.find((s) => s.id === view)
            if (!scenario) throw Error('没有这个场景。')
            const stop = () => void recorder.stop()
            signal.addEventListener('abort', stop, { once: true })
            try {
              await recorder.open(site, scenario, job.task.browser ?? 'chrome')
              ready()
              await recorder.done
            } finally {
              signal.removeEventListener('abort', stop)
              await recorder.stop()
            }
          })
          .catch(async (e) => {
            run.error = String(e)
            await recorder.stop()
            reject(e)
          })
      })
    }
    const run = capture
    if (!run || run.id !== id) throw Error('当前没有此版本的演示录制。')
    if (command === 'mark') run.recorder.mark()
    if (command === 'stop') await run.recorder.stop()
    if (!run.recorder.current.active) await run.finished
    if (run.error) throw Error(run.error)
    return run.recorder.current
  })
  function saved(job: Job, key: string) {
    const entry = job.tours?.find((t) => t.id === key)
    if (!entry) throw Error('该演示不存在或已被删除。')
    return entry
  }
  expose('saveTour', async (id, input, key) => {
    const { job, project } = await workshop.source(id)
    if (store.active || store.job(id) !== job) throw Error('请在任务结束后保存。')
    if (key !== undefined) saved(job, key)
    const parsed = tourSchema.safeParse(input)
    if (!parsed.success) {
      const { path, message } = parsed.error.issues[0]
      const prefix =
        path[0] === 'actions' && typeof path[1] === 'number' ? '第 ' + (path[1] + 1) + ' 步：' : ''
      throw Error(
        prefix +
          (path[0] === 'title'
            ? '请填写演示名称。'
            : /[\u4e00-\u9fff]/.test(message)
              ? message
              : '请核对动作、坐标、等待时间和预期值。'),
      )
    }
    const tour = parsed.data
    if (privateText.test(JSON.stringify(tour))) throw Error('演示含有疑似凭据，请去掉后再保存。')
    scenarioFor(tour, project.scenarios)
    const others = (job.tours ?? []).filter((t) => t.id !== key)
    if (others.length >= 24) throw Error('每个版本最多保存 24 条演示。')
    if (others.some((t) => t.tour.title === tour.title)) throw Error('该名称已经存在，请换个名字。')
    const entry: SavedTour = { id: key ?? randomUUID(), tour, updated: Date.now() }
    store.recordStudy(job, 'tours', [entry, ...others])
    return entry
  })
  expose('deleteTour', async (id, key) => {
    const { job } = workshop.version(id)
    if (store.active) throw Error('请先结束任务。')
    saved(job, key)
    store.recordStudy(
      job,
      'tours',
      job.tours!.filter((t) => t.id !== key),
    )
  })
  async function check({ job, site, project, paths, signal, digest }: Study, key: string) {
    const entry = saved(job, key)
    const scenario = scenarioFor(entry.tour, project.scenarios)
    const report = await verifyTour(site, paths.temp, scenario, job.task.browser ?? 'chrome', signal)
    signal.throwIfAborted()
    store.recordStudy(
      job,
      'tours',
      job.tours!.map((t) => (t === entry ? { ...t, digest, result: report.status } : t)),
    )
    return { report, scenario, digest, job, project }
  }
  expose('testTour', async (id, key) => (await workshop.run(id, (run) => check(run, key))).report)
  expose('promoteTour', async (id, key) => {
    // A saved status is for display only. Re-run even after a restart and
    // bind the subsequent full regression to this exact snapshot.
    const { job, report, scenario, digest, project } = await workshop.run(id, (run) => check(run, key))
    if (report.status !== 'passed') throw Error('结果不稳定或缺少终点断言，未加入回归。')
    if (project.scenarios.some((s) => s.id === scenario.id)) throw Error('已有同名回归路线，请另取名称。')
    if (project.scenarios.length >= 20) throw Error('已达到项目的 20 条路线限制。')
    if (project.questions.length) throw Error('原项目还需模型评审画面，不能用纯本地回放替代。')
    return store.extend(job, { scenario, digest })
  })
  return workshop
}
