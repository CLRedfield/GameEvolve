import { app, dialog, shell, Notification, type BrowserWindow } from 'electron'
import { storage, selectHome, dataLocation, isProfile } from '../storage/layout.js'
import { basename, join } from 'node:path'
import { cleanStorage, usage } from './maintenance.js'
import { preferencesSchema, validatePrefs } from './preferences.js'
import type { Desktop, Job, Expose } from './shared.js'
import type { Store } from './store.js'
import { portableOptions } from '../skill-options.js'
import { antigravity, isApiConnection, loginProviders } from '../model-controls.js'
import { desktopApis } from '../pi/api.js'
import { inspectEnvironment, exportSettings, importSettings } from './utilities.js'

export async function confirm(win: BrowserWindow, message: string, detail: string, action: string) {
  const result = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'GameEvolve',
    message,
    detail,
    buttons: ['取消', action],
    defaultId: 0,
    cancelId: 0,
  })
  return result.response === 1
}

export function settingsIPC(
  win: BrowserWindow,
  root: string,
  store: Store,
  expose: Expose,
  applyTheme: () => void,
  authBusy: () => boolean,
) {
  const userData = storage!.root
  expose('preferences', async (prefs) => {
    if (prefs.localOnly && authBusy()) throw Error('请先完成或取消登录和模型检测。')
    store.preferences(prefs)
    applyTheme()
  })
  expose('cleanStorage', async (project) => {
    if (
      !(await confirm(
        win,
        project ? '整理该项目的历史副本？' : '整理历史副本并清空 Unity 缓存？',
        '只归档可校验的旧副本、清理超过保留期的复测附件。保留版本内容、可恢复记录、收藏和经验。',
        '整理空间',
      ))
    )
      return '已取消'
    return cleanStorage(storage!, store, project)
  })
  expose('exportPrefs', async () => exportSettings(win, store.data.prefs))
  expose('importPrefs', async () => {
    const prefs = await importSettings(win)
    if (prefs === null) return null
    // A portable profile cannot opt another machine into sharing local documents or paid services.
    const { extraSkills, imageService, skillOptions, confirmImage } = store.data.prefs
    const imported = validatePrefs(prefs)
    // Treat personal skill overrides as machine-local authorizations too.
    imported.skillOptions = portableOptions(imported.skillOptions, skillOptions)
    return {
      ...imported,
      // A portable profile cannot select a locally stored API key.
      selectedModel: isApiConnection(imported.selectedModel.split(':')[0])
        ? store.data.prefs.selectedModel
        : imported.selectedModel,
      extraSkills,
      imageService,
      confirmImage,
      writeMode: store.data.prefs.writeMode,
      learnFromRuns: store.data.prefs.learnFromRuns,
    }
  })
  expose('info', async () => ({
    version: app.getVersion(),
    platform: process.platform + ' / ' + process.arch,
    electron: process.versions.electron,
    userData,
    locationSource: dataLocation().source,
    notifications: Notification.isSupported(),
  }))
  expose('chooseData', async () => {
    if (store.active || authBusy()) throw Error('请在任务结束后切换数据目录。')
    const result = await dialog.showOpenDialog(win, {
      title: '选择存储位置 · 使用其中的 GameEvolve 文件夹',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled) return
    const dir = result.filePaths[0]
    const path =
      isProfile(dir) || basename(dir).toLowerCase() === 'gameevolve' ? dir : join(dir, 'GameEvolve')
    if (
      !(await confirm(
        win,
        '下次启动时切换到独立的资料库？',
        path + '\n已有任务、登录和偏好留在原目录，不移动或合并。切回原目录即可再次使用。',
        '下次启动时切换',
      ))
    )
      return
    await selectHome(path)
    return path
  })
  expose('openData', async () => {
    const error = await shell.openPath(userData)
    if (error) throw Error(error)
  })
  expose('clearRecent', async (kind) => {
    if (kind !== 'sites' && kind !== 'jobs') throw Error('未知操作。')
    if (kind === 'jobs' && store.active) throw Error('请先停止运行中的任务。')
    const label = kind === 'jobs' ? '运行历史' : '最近项目'
    if (
      !(await confirm(
        win,
        '清空' + label + '？',
        '仅移除桌面工作台中的' +
          label +
          '记录，不能恢复。' +
          (kind === 'jobs' ? '同时移除消息中的参考图。' : '') +
          '游戏、实验副本、报告、实机截图和录像均不会删除。' +
          (kind === 'jobs' &&
          store.data.jobs.some(
            (j) => j.delivery && ['applied', 'applying', 'restoring'].includes(j.delivery.state),
          )
            ? '\n清空后将无法再从历史里撤销采纳。需要恢复原工程，请先取消。'
            : ''),
        '清空记录',
      ))
    )
      return false
    store.clear(kind)
    return true
  })
  let scanning = false
  expose('inspectData', async () => {
    if (scanning) throw Error('正在统计空间，请稍候。')
    scanning = true
    try {
      return {
        ...(await usage(storage!, store.data.jobs)),
        appMemory: app.getAppMetrics().reduce((bytes, p) => bytes + p.memory.workingSetSize * 1024, 0),
      }
    } finally {
      scanning = false
    }
  })
  let testing = false
  expose('diagnose', async (browser, video) => {
    if (testing) throw Error('环境检测正在进行。')
    if (store.active) throw Error('请等待任务结束再进行环境检测。')
    testing = true
    try {
      return await inspectEnvironment(
        root,
        preferencesSchema.shape.browser.parse(browser),
        preferencesSchema.shape.video.parse(video),
      )
    } finally {
      testing = false
    }
  })
  expose('accounts', async () => (await import('../pi/accounts.js')).getAccounts())
  expose('apiConnections', async () => (await desktopApis()).list())
  let updatingApi = false
  const updateApi = async <T>(action: () => Promise<T>) => {
    if (store.active || authBusy() || updatingApi) throw Error('请等当前任务或账号操作结束。')
    updatingApi = true
    try {
      return await action()
    } finally {
      updatingApi = false
    }
  }
  expose('saveApi', (input) =>
    updateApi(async () => {
      if (store.data.prefs.localOnly) throw Error('请先关闭「仅本地模式」并保存。')
      return (await desktopApis()).save(input)
    }),
  )
  expose('removeApi', (provider) =>
    updateApi(async () => {
      const apis = await desktopApis()
      const item = (await apis.list()).find((c) => c.provider === provider)
      if (!item) throw Error('未找到这个 API 连接。')
      if (
        !(await confirm(
          win,
          '移除 ' + item.model + '？',
          '将删除本机保存的连接和密钥，不会注销服务商的密钥。使用此连接的会话需要重新选择模型。',
          '移除连接',
        ))
      )
        return false
      if (store.active || authBusy()) throw Error('请等当前任务或账号操作结束。')
      await apis.remove(provider)
      return true
    }),
  )
  expose('logout', async (provider) => {
    if (!loginProviders.includes(provider)) throw Error('未知身份。')
    const google = provider === antigravity
    const ready = () => {
      if (authBusy() || store.active) throw Error('任务或登录进行中，暂时无法退出账号。')
    }
    ready()
    if (
      !(await confirm(
        win,
        google ? '断开 Antigravity？' : '退出 ' + provider + '？',
        google
          ? '只移除 GameEvolve 中的 Gemini 模型列表，不退出系统中的 Google 账号。使用这些模型的会话需要重新连接或手动换模型。'
          : '只退出当前资料库保存的订阅登录，不影响其他 Pi 应用。不会取消订阅或删除 API 密钥。',
        google ? '断开连接' : '退出登录',
      ))
    )
      return false
    ready()
    await (await import('../pi/accounts.js')).logout(provider)
    return true
  })
}

const lastQuestion = new WeakMap<Job, string>()
const notifiedFirst = new WeakSet<Job>()
const notifiedStage = new WeakSet<Job>()

export function notifyCompletion(win: BrowserWindow, job: Job, policy: 'off' | 'all' | 'attention') {
  const question = job.status === 'running' && job.workflow?.question?.id
  const first = job.status === 'running' && !!job.firstPlayableAt && !notifiedFirst.has(job)
  if (first) notifiedFirst.add(job)
  if (question && lastQuestion.get(job) === question) return
  if (question) lastQuestion.set(job, question)
  if (
    (!job.ended && !question && !first) ||
    policy === 'off' ||
    win.isDestroyed() ||
    win.isFocused() ||
    !Notification.isSupported()
  )
    return
  const phase = job.producer?.phase
  const prompt =
    phase === 'review'
      ? '制作阶段已完成复测，等待你的验收。'
      : phase === 'hold'
        ? '制作计划已暂停。'
        : phase === 'blocked'
          ? '制作验收未通过，请核对记录。'
          : ''
  if (job.ended && phase) {
    if (!prompt || notifiedStage.has(job)) return
    notifiedStage.add(job)
  }
  const body =
    prompt ||
    (question
      ? 'Agent 正在等待你的回答。'
      : first && policy === 'all'
        ? '首个可玩版本已通过复测，可以边制作边试玩。'
        : job.status === 'passed'
          ? '任务已完成。'
          : job.status === 'partial'
            ? job.forkRound
              ? '手选分支已通过本地复测。'
              : job.changes?.files.length
                ? '已保留改动，仍有待解决项。'
                : '本次未保留改动，请查看任务记录。'
            : job.status === 'failed'
              ? '运行失败。请查看任务记录。'
              : '')
  if (!body || (!prompt && job.status === 'passed' && policy === 'attention')) return
  // Keep project names, paths and feedback off the lock screen.
  const notice = new Notification({ title: 'GameEvolve', body })
  notice.on('click', () => {
    if (!win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
  })
  notice.show()
}
