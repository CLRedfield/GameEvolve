import { dialog, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { extname } from 'node:path'
import { privateText } from '../adapters/project.js'
import { current } from '../routes.js'
import { checkoutDigest, loadIndex, objectFile } from '../storage/versions.js'
import { recipeId } from '../core/recipe.js'
import { raster, replaceable } from '../studio/artwork.js'
import { replacementSchema, type ReplacementFile } from '../studio/assets.js'
import { catalog, traceAssets, classify } from '../studio/catalog.js'
import { reviewAsset } from '../studio/compare-art.js'
import type { Workshop } from './workshop.js'
import type { Expose } from './shared.js'
import { readImage, screen } from './asset-images.js'
import { confirm } from './settings-ipc.js'

type Pending = ReplacementFile & {
  id: string
  token: string
  digest: string
  recipe: string
  width: number
  height: number
  checked?: string[]
}
export function registerArtStudio(win: BrowserWindow, work: Workshop, expose: Expose) {
  const { store } = work
  let pending: Pending | undefined
  const clear = () => {
    pending = undefined
  }
  win.once('closed', clear)
  win.webContents.on('render-process-gone', clear)
  const pick = (id: string, token: string) => {
    if (!pending || pending.id !== id || pending.token !== token) throw Error('预览已过期，请重新选择图片。')
    return pending
  }
  async function original(id: string, name: string) {
    const { job, paths } = work.version(id)
    const index = await loadIndex(job.output, 'play')
    const expected = index.get(name)
    if (!expected || !raster(name) || privateText.test(name)) throw Error('请从当前版本的图片列表中选择。')
    const image = await readImage(objectFile(paths, expected), name, expected)
    return { ...image, digest: checkoutDigest(index), before: expected }
  }
  expose('assets', async (id) =>
    work.run(id, async ({ site, job, project, signal }) =>
      catalog(site, await loadIndex(job.output, 'play'), project.style, signal),
    ),
  )
  expose('assetPreview', async (id, name) => (await original(id, name)).sample)
  expose('traceAssets', async (id) =>
    work.run(id, async (run) => {
      const index = await loadIndex(run.job.output, 'play')
      return traceAssets(run, run.digest, run.project, new Set(classify(index).assets.keys()))
    }),
  )
  expose('chooseArtwork', async (id, name) =>
    store.study(async () => {
      if (!replaceable(name)) throw Error('只能替换非内容寻址的静态图片。')
      const before = await original(id, name)
      const { project } = await work.source(id)
      if (project.questions.length) throw Error('此版本有独立看图问答，不能用局部离线换图代替。')
      const ext = extname(name).slice(1).toLowerCase()
      const result = await dialog.showOpenDialog(win, {
        title: '选择与原图同尺寸、同格式的图片',
        properties: ['openFile'],
        filters: [{ name: '本地图片', extensions: before.kind === 'jpeg' ? ['jpg', 'jpeg'] : [ext] }],
      })
      if (result.canceled || result.filePaths.length !== 1) return null
      const next = await readImage(result.filePaths[0], name)
      if (
        before.kind !== next.kind ||
        before.sample.width !== next.sample.width ||
        before.sample.height !== next.sample.height
      )
        throw Error(
          '尺寸或格式不符。请选择 ' +
            before.sample.width +
            ' × ' +
            before.sample.height +
            ' 的 ' +
            before.kind.toUpperCase() +
            '。',
        )
      if (next.digest === before.before) throw Error('与原图完全相同，没有需要验证的变化。')
      const token = randomUUID()
      pending = {
        id,
        token,
        digest: before.digest,
        recipe: recipeId(project),
        data: next.data,
        width: next.sample.width,
        height: next.sample.height,
        stamp: { path: name, before: before.before, after: next.digest },
      }
      return { token, sample: next.sample }
    }),
  )
  expose('discardArtwork', async (id, token) => {
    if (pending?.id === id && pending.token === token) clear()
  })
  expose('reviewArtwork', async (id, token) =>
    work.run(id, async (run) => {
      const draft = pick(id, token)
      draft.checked = undefined
      if (draft.digest !== run.digest || draft.recipe !== recipeId(run.project))
        throw Error('工程内容已经变化。')
      const report = await reviewAsset(run, run.project, draft, screen)
      run.signal.throwIfAborted()
      if (report.allowed && draft === pending) draft.checked = report.routes
      return report
    }),
  )
  expose('keepArtwork', async (id, token, note) => {
    const accepted = await store.study(async () => {
      const draft = pick(id, token)
      if (!draft.checked?.length) throw Error('请先完成原图与候选图的实机对照。')
      const { project, job } = await work.source(id)
      const route = () => current(store.data.books![job.threadId ?? job.id])
      const branch = route().id
      if (route().tip !== id) throw Error('请从当前分支最新的保存点开始。')
      const index = await loadIndex(job.output, 'play')
      if (checkoutDigest(index) !== draft.digest || recipeId(project) !== draft.recipe)
        throw Error('版本已有变化，请重新对照。')
      const stamp = replacementSchema.parse({
        ...draft.stamp,
        width: draft.width,
        height: draft.height,
        source: id,
        routes: draft.checked,
        note,
      })
      if (privateText.test(stamp.note)) throw Error('说明中疑似含有凭据。')
      if (
        !(await confirm(
          win,
          '确认将局部换图保存为独立分支？',
          [
            stamp.path + ' · ' + stamp.width + ' × ' + stamp.height,
            stamp.before.slice(0, 12) + ' → ' + stamp.after.slice(0, 12),
            '已确认外观：' + stamp.note,
            '加载路线：' + stamp.routes.join('、'),
            '将对已预览的图片重新执行完整回归。新分支仅导出副本，原工程与原分支不变。',
          ].join('\n'),
          '换图并开分支',
        ))
      )
        return
      if (draft !== pending || route().id !== branch || route().tip !== id) throw Error('预览或分支已改变。')
      index.set(stamp.path, stamp.after)
      return {
        job,
        digest: checkoutDigest(index),
        artwork: { stamp, data: draft.data, recipe: draft.recipe },
      }
    })
    if (!accepted) return null
    const next = store.extend(accepted.job, { digest: accepted.digest, artwork: accepted.artwork })
    clear()
    return next
  })
}
