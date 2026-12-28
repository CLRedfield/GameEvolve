import { run, TaskSchema } from '../engine.js'
import { legacyProfile } from './bootstrap.js'
import { storage, dataLocation, inside } from '../storage/layout.js'
import { resources } from '../storage/runtime.js'
import { policies } from '../storage/policy.js'
import { clipboard, app, BrowserWindow, dialog, ipcMain, shell, nativeTheme } from 'electron'
import { join, dirname, relative } from 'node:path'
import { readFile, mkdir, realpath } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { commandSchema, type Command } from '../agent/contracts.js'
import { ProjectSchema } from '../core/contracts.js'
import { identify } from '../adapters/project.js'
import { openUnity } from '../adapters/cli.js'
import { ScenarioSchema } from '../browser/contracts.js'
import { previewGame } from '../browser/browser.js'
import { trendFor } from './trends.js'
import { artifact, frame, summary, readPatch, conceptPreview, buttonFrames } from '../report/results.js'
import { Store, savedState } from './store.js'
import { migrate } from './migrate.js'
import { defaults } from './preferences.js'
import { materializeVersion, previewVersion, isVersion } from '../storage/versions.js'
import { playable } from '../routes.js'
import { continueTask, snapshotOf } from './thread.js'
import { optionalEntry, sourceFiles } from '../core/workspace.js'
import type { Desktop, Provider, Job } from './shared.js'
import { registerWorkshop } from './workshop.js'
import { confirm, settingsIPC, notifyCompletion } from './settings-ipc.js'
import { login } from '../pi/auth.js'
import { desktopApis } from '../pi/api.js'
import {
  antigravity,
  isApiConnection,
  modelControlsSchema,
  modelKey,
  selectedFields,
  thinkingLabels,
  type ModelControls,
} from '../model-controls.js'

const root = app.getAppPath()
const preload = join(import.meta.dirname, 'preload.cjs')
let cancel: AbortController | undefined
let answer: ((text: string) => void) | undefined

async function modelLabel(key: string) {
  if (!key) return '自动选择的 OpenAI 订阅模型'
  const { provider, model } = selectedFields(key)
  if (!provider || !isApiConnection(provider)) return key
  const api = (await (await desktopApis()).list()).find((c) => c.provider === provider && c.model === model)
  if (!api) throw Error('这个 API 连接已更改或移除，请重新选择模型。')
  return model + ' · ' + new URL(api.baseUrl).host + '（API 可能收费）'
}

async function signIn(win: BrowserWindow, provider: Provider) {
  if (cancel) throw Error('已在等待授权')
  const ctrl = (cancel = new AbortController())
  try {
    await login(provider, {
      signal: ctrl.signal,
      notify(message, url) {
        if (!win.isDestroyed()) win.webContents.send('ge:auth', message, false)
        if (url) {
          const link = new URL(url)
          if (!['https://auth.openai.com', 'https://chatgpt.com'].includes(link.origin))
            throw Error('不支持的授权地址')
          void shell.openExternal(link.href)
        }
      },
      prompt(label, signal) {
        return new Promise<string>((res, rej) => {
          answer = res
          if (!win.isDestroyed()) win.webContents.send('ge:auth', label, true)
          const aborted = () => rej(Error('登录已取消'))
          ;(signal ?? ctrl.signal).addEventListener('abort', aborted, { once: true })
        })
      },
    })
  } finally {
    answer = undefined
    cancel = undefined
  }
}

function start() {
  const win = new BrowserWindow({
    title: 'GameEvolve · ' + app.getVersion(),
    width: 1220,
    height: 800,
    minWidth: 805,
    minHeight: 570,
    show: false,
    backgroundColor: '#fafafa',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#ffffff', symbolColor: '#232324', height: 42 },
    icon: join(root, 'resources', 'mark.ico'),
    webPreferences: {
      preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  })
  win.setMenu(null)
  const send = (job: Job) => {
    if (!win.isDestroyed()) win.webContents.send('ge:job', job, store.data.books?.[job.threadId ?? job.id])
    notifyCompletion(win, job, store.data.prefs.notifications)
  }
  const store = new Store(
    app.getPath('userData'),
    root,
    send,
    (service, subscription, correction, backdrop) =>
      confirm(
        win,
        backdrop
          ? '按设计稿补全一张无文字、无按钮的场景原画？'
          : correction
            ? '首张示意图未通过。根据反馈再生成一张？'
            : '为本次改版生成一张整屏示意图？',
        service +
          (correction ? '\n未通过项：' + correction.slice(0, 400) : '') +
          (backdrop
            ? '\n将发送已核验的设计稿和移除界面的提示词。'
            : '\n将发送美术提示词和模型支持的实机画面。') +
          (subscription ? '使用已登录订阅，工具权限与额度以服务返回为准。' : '此服务可能单独计费。') +
          '\n取消不再发送这张图。大改或必需模式没有合格稿时只保留实机诊断。',
        backdrop ? '生成独立原画' : correction ? '修正并重新生成' : '生成示意图',
      ),
    run,
    (id, event) => {
      if (!win.isDestroyed()) win.webContents.send('ge:progress', id, event)
    },
  )
  const applyTheme = () => {
    const { theme } = store.data.prefs
    const dark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
    win.setTitleBarOverlay({ color: dark ? '#1d1d1f' : '#ffffff', symbolColor: dark ? '#eeeef0' : '#232324' })
  }
  applyTheme()
  nativeTheme.on('updated', () => {
    if (!win.isDestroyed() && store.data.prefs.theme === 'system') applyTheme()
  })
  const allowedConfigs = new Set<string>()
  function expose<K extends Exclude<keyof Desktop, 'authEvent' | 'track' | 'progress'>>(
    name: K,
    handler: Desktop[K],
  ) {
    ipcMain.handle('ge:' + name, (ev, ...params) => {
      if (ev.senderFrame !== win.webContents.mainFrame) throw Error('不允许的请求')
      return (handler as (...args: unknown[]) => unknown)(...params)
    })
  }
  expose('copy', async (text) => {
    if (typeof text !== 'string' || text.length > 20000) throw Error('复制内容无效。')
    clipboard.writeText(text)
  })
  expose('forgetThread', async (thread) => {
    if (!store.data.books?.[thread] || store.active) throw Error('请在任务结束后选择要移除的会话。')
    if (
      !(await confirm(
        win,
        '移除整个会话？',
        '将移除此会话的分支、草稿、参考图、收藏和恢复记录，无法撤销。硬盘上的游戏、输出和报告不会被删除。' +
          (store.data.jobs.some(
            (j) =>
              j.threadId === thread &&
              j.delivery &&
              ['applied', 'applying', 'restoring'].includes(j.delivery.state),
          )
            ? '\n这也会移除「撤销采纳」入口，不会自动恢复原工程。需要恢复请先取消。'
            : ''),
        '移除会话',
      ))
    )
      return false
    store.forgetThread(thread)
    return true
  })
  expose('manage', async (id, action) => store.manage(id, action))
  expose('snapshot', async () => {
    const { experience, learningSalt, ...publicData } = store.data
    return publicData
  })
  settingsIPC(win, root, store, expose, applyTheme, () => !!cancel)
  const workshop = registerWorkshop(win, store, expose, (site, project) => confirmUnity(site, project))
  expose('models', async () =>
    store.data.prefs.localOnly ? [] : (await import('../pi/index.js')).listModels(),
  )
  expose('testModel', async (input) => {
    const check = () => {
      if (store.data.prefs.localOnly) throw Error('仅本地模式下无法请求模型。')
      if (store.active || cancel) throw Error('请等待当前任务或登录结束。')
    }
    check()
    const selection = modelControlsSchema.shape.selectedModel.parse(input)
    const { listModels, probeModel } = await import('../pi/client.js')
    const model = (await listModels()).find(
      (m) =>
        (m.vision || isApiConnection(m.provider)) &&
        (selection ? m.provider + ':' + m.id === selection : m.automatic && m.subscription),
    )
    if (!model) throw Error('模型不可用，请刷新列表后重新选择。')
    const usage = !model.subscription
      ? '将向所选 API 发送一次请求，服务商可能收费。'
      : model.provider === antigravity
        ? '使用一次 Antigravity 额度。'
        : '使用一次订阅请求。'
    if (
      !(await confirm(
        win,
        '实测 ' + model.name + '？',
        usage +
          '只发一道算术题，检查' +
          (model.vision ? '工具调用' : '文字回复') +
          '。不发送项目、对话、技能或图片。',
        '开始检测',
      ))
    )
      return
    check()
    const controller = (cancel = new AbortController())
    try {
      return await resources(
        storage!.root,
        policies.parse({ ...store.data.prefs, maxCalls: 1 }),
        controller.signal,
        () => {},
        (signal) => probeModel(model, signal),
      )
    } catch (error) {
      if (controller.signal.aborted) return
      throw error
    } finally {
      cancel = undefined
    }
  })
  expose('imageModels', async () =>
    store.data.prefs.localOnly ? [] : (await import('../pi/index.js')).listImageModels(),
  )
  expose('skills', async () => (await import('../pi/skills.js')).listSkills(join(root, 'skills')))
  expose('patterns', async (reset) => {
    if (
      reset === true &&
      (await confirm(
        win,
        '清空实测经验？',
        '清空本机累计的跨项目统计。保留手动经验、技能和历史报告。',
        '清空统计',
      ))
    )
      return store.patterns(true)
    return store.patterns()
  })
  expose('lessons', async (id, input) => store.lessons(id, input))
  expose('draftSkill', async (text) => {
    if (store.data.prefs.localOnly || store.active) throw Error('请先结束当前任务并启用在线模型')
    const selected = selectedFields(store.data.prefs.selectedModel)
    const api = selected.provider && isApiConnection(selected.provider)
    if (
      (api || store.data.prefs.confirmPi) &&
      !(await confirm(
        win,
        api ? '使用 ' + (await modelLabel(modelKey(selected))) + ' 起草技能？' : '使用订阅模型起草技能？',
        '只发送预览中的文字，不发送项目文件。',
        '起草',
      ))
    )
      throw Error('已取消')
    return (await import('../pi/author.js')).draftSkill(
      text,
      join(root, 'skills'),
      undefined,
      selected.provider === antigravity || api ? selected : undefined,
    )
  })
  expose('installSkill', async (input) => {
    const prefs = store.data.prefs
    if (prefs.extraSkills.length >= 64) throw Error('技能授权已达上限')
    const name = await (await import('../pi/author.js')).installSkill(input, join(root, 'skills'))
    store.preferences(
      { ...store.data.prefs, extraSkills: [...new Set([...store.data.prefs.extraSkills, name])] },
      store.data.outputBase,
    )
    return store.data.prefs
  })
  expose('openSkills', async () => {
    const { root: home, skills: dir } = storage!
    for (const path of [home, dir]) {
      await mkdir(path, { recursive: true })
      if (relative(path, await realpath(path))) throw Error('不支持链接到其他位置的技能目录。')
    }
    const error = await shell.openPath(dir)
    if (error) throw Error(error)
  })
  expose('login', async (provider) => {
    if (store.data.prefs.localOnly) throw Error('仅本地模式下无法发起在线登录。')
    if (store.active) throw Error('任务完成后再连接账号。')
    if (provider === antigravity && !(await import('../pi/antigravity-acp.js')).agyPath()) {
      await shell.openExternal('https://antigravity.google/docs/getting-started/?tab=cli')
      throw Error('已打开 Google 官方安装指南。请安装 Antigravity CLI 后刷新。')
    }
    return signIn(win, provider)
  })
  expose('respond', async (value) => {
    if (value === null) cancel?.abort()
    else if (value.trim() && value.length < 8192 && !value.startsWith('sk-')) {
      answer?.(value.trim())
      answer = undefined
    } else throw Error('仅接受授权回调地址或授权码')
  })
  expose('example', async () => {
    const demo = join(root, 'resources', 'example')
    return store.start({
      site: join(demo, 'game'),
      config: join(demo, 'project.json'),
      mode: 'local',
      rounds: 0,
    })
  })
  expose('chooseSite', async () => {
    const {
      filePaths: [dir],
    } = await dialog.showOpenDialog(win, {
      title: '选择 Web 游戏发布目录或 Unity 工程根目录',
      properties: ['openDirectory'],
    })
    if (dir && dir !== dirname(dir)) {
      store.remember(dir)
      return dir
    }
    return null
  })
  expose('forget', async (site) => {
    store.data.sites = store.data.sites.filter((s) => s !== site)
    store.save()
  })
  expose('chooseConfig', async () => {
    const {
      filePaths: [file],
    } = await dialog.showOpenDialog(win, {
      title: '载入回放与风格配置',
      properties: ['openFile'],
      filters: [{ name: '项目配置', extensions: ['json'] }],
    })
    if (!file) return null
    const parsed = ProjectSchema.safeParse(JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')))
    if (!parsed.success) throw Error('项目配置格式不符：' + parsed.error.issues[0].message)
    allowedConfigs.add(file)
    return { path: file, goal: parsed.data.goal, rounds: parsed.data.max_rounds }
  })
  const trustedUnity = new Set<string>()
  const confirmUnity = async (site: string, project = site) => {
    await materializeVersion(site)
    if ((await identify(site)).engine !== 'unity' || trustedUnity.has(project)) return true
    if (
      !(await confirm(
        win,
        '使用 Unity 运行受信任工程？',
        '工程：' +
          project +
          '\nUnity 及包会在本机运行副本中的工程脚本和候选 C#，不会隔离网络、存档或系统权限。仅打开可信项目。',
        '运行副本',
      ))
    )
      return false
    trustedUnity.add(project)
    return true
  }
  const checkSite = (site: string) => {
    if (
      !site ||
      (!store.data.sites.includes(site) &&
        !store.data.jobs.some(
          (j) =>
            j.task.site === site ||
            (playable(j) && join(j.output, 'play') === site) ||
            (j.frozen?.site && join(j.output, 'input') === site),
        ))
    )
      throw Error('请先选择项目目录')
  }
  expose('projectInfo', async (site) => {
    checkSite(site)
    await materializeVersion(site)
    return identify(site)
  })
  expose('sources', async (site) => {
    checkSite(site)
    await materializeVersion(site)
    return sourceFiles(site)
  })
  expose('reference', async (id, index) => store.references.preview(store.job(id), index))
  const begin = async (
    task: Job['task'],
    parent?: string,
    replacement?: string,
    resume?: Command,
    images?: string[],
  ) => {
    task = TaskSchema.parse(task)
    if (task.site) checkSite(task.site)
    if (
      task.config &&
      !allowedConfigs.has(task.config) &&
      !store.data.jobs.some(
        (j) =>
          j.task.config === task.config ||
          join(j.output, 'project.json') === task.config ||
          (j.frozen?.config && join(j.output, 'seed', 'project.json') === task.config),
      )
    )
      throw Error('请重新选择配置文件')
    if (!task.chat) {
      const base = parent ? store.job(parent) : undefined
      const project =
        base && snapshotOf(base).site === task.site
          ? base.originalSite || base.task.site || task.site
          : task.site
      if (task.site && !(await confirmUnity(task.site, project))) return null
      const origin = replacement
        ? (store.job(replacement).originalSite ?? project)
        : base?.originalSite || project
      if (
        store.data.prefs.writeMode === 'direct' &&
        !task.create &&
        !store.bundled(origin) &&
        task.mode !== 'init' &&
        (task.mode !== 'local' || !!task.config) &&
        task.rounds !== 0 &&
        task.strategy !== 'plan' &&
        !store.directGrants.has(origin)
      ) {
        if (
          !(await confirm(
            win,
            '允许本次会话自动写回此工程？',
            origin +
              '\n仅在全部验收通过后更新原有文件及配套的独立原画。当前资料库保存恢复点，检测到外部修改就停止。关闭应用或切换模式后重新确认。',
            '允许写回',
          ))
        )
          return null
        store.directGrants.add(origin)
      }
    }
    if (task.mode === 'pi' && !store.data.prefs.localOnly && store.data.prefs.confirmPi) {
      const model =
        (await modelLabel(modelKey(task))) +
        '（思考：' +
        thinkingLabels[task.thinking ?? store.data.prefs.thinking] +
        '）'
      const prefs = store.data.prefs
      const attachmentCount =
        images?.length ??
        (replacement ? store.job(replacement) : resume && parent ? store.job(parent) : undefined)?.references
          ?.length
      const imageNotice =
        (task.imageMode ?? prefs.imageMode) === 'off' || task.strategy === 'plan'
          ? ''
          : prefs.confirmImage
            ? '生图前另行确认。'
            : '需要生图时自动发送提示词和支持的参考画面。首稿后最多再修正一次或用订阅补全独立原画，合计最多两张。'
      if (
        !(await confirm(
          win,
          task.chat
            ? '允许向在线模型提问？'
            : resume
              ? '允许恢复此 Agent 任务？'
              : '允许本次任务使用在线模型？',
          (task.site
            ? '项目：' + task.site
            : task.create
              ? '创造游戏 · 独立 Web 工程'
              : '仅聊天 · 未关联项目') +
            (attachmentCount ? '\n这条消息还将发送 ' + attachmentCount + ' 张用户附带的参考图。' : '') +
            '\n将向 ' +
            model +
            (task.chat
              ? ' 发送问题、最近会话、确认的经验和已授权的技能资料。不读取游戏源码或截图。'
              : ' 发送目标、计划、已确认的回答、分支知识、已确认经验、匿名实测统计摘要、最近会话、授权范围内的源码与技能、反馈和实机画面。' +
                (task.strategy === 'plan'
                  ? '仅调查和规划，不改动游戏。'
                  : '收尾时会用差异和复测结果生成总结。') +
                imageNotice),
          task.chat ? '提问' : resume ? '恢复任务' : '开始任务',
        ))
      )
        return null
    }
    return store.start(task, parent, replacement, resume, images)
  }
  expose('start', (task, parent, images) => begin(task, parent, undefined, undefined, images))
  expose('retry', async (id, edit, options) =>
    begin(store.retryTask(id, edit, options), store.job(id).parent, id),
  )
  expose('fork', async (id, round) => {
    const job = store.job(id)
    if (!(await confirmUnity(job.frozen?.site ? join(job.output, 'input') : job.task.site, job.originalSite)))
      throw Error('已取消复测')
    return store.fork(id, round)
  })
  expose('entryCandidate', async (id) => {
    const { config } = snapshotOf(store.job(id))
    if (!config) return null
    const project = ProjectSchema.parse(JSON.parse((await readFile(config, 'utf8')).replace(/^\uFEFF/, '')))
    return optionalEntry(project)
  })
  expose('continueThread', async (id, message, options, images) => {
    const source = store.job(id)
    const task = continueTask(source, message, options, store.data.prefs)
    return begin(task, id, undefined, undefined, images)
  })
  expose('stop', async (id) => store.stop(id))
  const authorizeMessage = async (id: string, queued: boolean, input?: ModelControls) => {
    const { task } = store.job(id)
    const controls = queued && input ? modelControlsSchema.parse(input) : undefined
    if (!store.data.prefs.confirmPi) return true
    const model = controls?.selectedModel ?? modelKey(task)
    return confirm(
      win,
      queued ? '允许这条消息排队续跑？' : '向当前 Pi 任务发送消息？',
      '模型：' +
        (await modelLabel(model)) +
        ' · 思考：' +
        thinkingLabels[controls?.thinking ?? task.thinking ?? 'auto'] +
        (queued
          ? '\n完成后自动从保留版（无改动时从输入版）启动一次独立任务。会发送消息、计划、回答、分支知识、最近会话、授权范围内的文件与技能和实机画面。'
          : '\n消息会在下一处可调整方向的步骤发往模型，不中断正在进行的评审。'),
      queued ? '加入队列' : '发送',
    )
  }
  expose('control', async (id, input, options) => {
    const command = commandSchema.parse(input)
    const job = store.job(id)
    if (job.status === 'stopped' || job.status === 'failed') {
      return begin(store.resumeTask(id, command, options), id, undefined, command)
    }
    if (command.kind === 'answer' && !(await authorizeMessage(id, false))) return null
    return store.control(id, command)
  })
  expose(
    'post',
    async (id, text, kind, options, controls, rounds, strategy) =>
      (await authorizeMessage(id, kind === 'followup', controls)) &&
      store.post(id, text, kind, options, controls, rounds, strategy),
  )
  expose('revise', async (id, messageId, action, text, options, controls) => {
    const pending = store.job(id).messages?.find((m) => m.id === messageId)
    if (
      (action === 'edit' || action === 'steer') &&
      !(await authorizeMessage(
        id,
        action === 'edit' && pending?.kind === 'followup',
        controls ?? pending?.controls,
      ))
    )
      return false
    return store.revise(id, messageId, action, text, options, controls)
  })
  expose('transfer', async (id, undo) => {
    if (typeof undo !== 'boolean') throw Error('无效操作')
    const job = store.job(id)
    const plan = await store.manualPlan(id, undo)
    const names = plan.files.map((f) =>
      f.before === null
        ? (undo ? '移除配套原画 · ' : '新增原画 · ') + f.path.slice(0, 15) + '….webp'
        : f.path,
    )
    const label = undo ? '撤销采纳' : '采纳到原工程'
    if (
      !(await confirm(
        win,
        undo ? '恢复采纳前的工程？' : '把这个版本写入原工程？',
        job.originalSite +
          '\n共 ' +
          names.length +
          ' 个文件' +
          (undo
            ? '。恢复采纳前的文件。' +
              (plan.files.some((f) => f.before === null) ? '移除本次新增且未改变的原画。' : '')
            : '。包含这个版本之前尚未写入的改动，可在这里撤销。') +
          '检测到外部改动会停止。\n' +
          names.slice(0, 15).join('\n') +
          (names.length > 15 ? '\n…' : ''),
        label,
      ))
    )
      return false
    await store.transfer(id, undo, plan)
    if (undo)
      await previews
        .get(id + ':original')
        ?.then((p) => p.close())
        .catch(() => {})
    return true
  })
  expose('diff', async (id) => readPatch(store.job(id).output))
  expose('concept', async (id) => conceptPreview(store.job(id).output))
  expose('summary', async (id) => {
    const job = store.job(id)
    const exportable =
      !!storage &&
      !!job.checkpoint &&
      !!job.originalSite &&
      playable(job) &&
      isVersion(storage, join(job.output, 'play'))
    const detached = !!storage && !!job.originalSite && inside(storage.root, job.originalSite)
    return { ...(await summary(job.output)), trend: trendFor(job, store.data.jobs), exportable, detached }
  })
  expose('exportProject', async (id) => {
    const job = store.job(id)
    if (!storage || !playable(job) || !job.checkpoint || !isVersion(storage, join(job.output, 'play')))
      throw Error('该版本尚未归档。')
    const {
      filePaths: [parent],
      canceled,
    } = await dialog.showOpenDialog(win, {
      title: '导出工程副本 · 在所选位置新建文件夹，不覆盖已有文件',
      buttonLabel: '导出到这里',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (canceled || !parent) return
    const destination = await store.exportProject(id, parent)
    store.remember(destination)
    shell.showItemInFolder(destination)
    return destination
  })
  const previews = new Map<string, ReturnType<typeof previewGame>>()
  win.once('closed', () => {
    for (const pending of previews.values()) void pending.then((p) => p.close()).catch(() => {})
  })
  expose('preview', async (id, adopted: boolean | 'first' = false) => {
    const job = store.job(id)
    const first = adopted === 'first'
    if (first && (!job.task.create || !job.firstPlayableAt)) throw Error('没有已归档的首版。')
    if (
      !first &&
      (typeof adopted !== 'boolean' ||
        (adopted && (!job.originalSite || job.delivery?.state !== 'applied' || job.status !== 'passed')))
    )
      throw Error('尚未采纳到原工程。')
    if (!first && !playable(job)) throw Error('请在任务结束、等待回答或暂停后试玩已通过检查的副本。')
    const output = first ? join(job.output, 'first') : job.output
    if (adopted !== true) await materializeVersion(join(output, 'play'))
    const root = adopted === true ? job.originalSite! : await artifact(output, 'play')
    const scenario = first
      ? ScenarioSchema.parse(JSON.parse(await readFile(join(output, 'scenario.json'), 'utf8')))
      : ProjectSchema.parse(JSON.parse(await readFile(await artifact(output, 'config'), 'utf8'))).scenarios[0]
    const info = await identify(root)
    if (info.engine === 'unity') {
      if (adopted) throw Error('已采纳。请在原 Unity 工程内进入 Play 模式。')
      if (await confirmUnity(root, job.originalSite)) {
        const preview = await previewVersion(storage!, job.output, job.id)
        store.previews.add(id)
        try {
          await openUnity(preview, info.version!)
        } finally {
          store.previews.delete(id)
        }
      }
      return
    }
    const key = first ? id + ':first' : adopted ? id + ':original' : id
    const current = previews.get(key)
    if (current) return (await current).page.bringToFront()
    const opening = previewGame(root, scenario, job.task.browser ?? 'chrome')
    previews.set(key, opening)
    store.previews.add(id)
    try {
      const { page } = await opening
      const close = () => {
        previews.delete(key)
        if (!previews.has(id) && !previews.has(id + ':original') && !previews.has(id + ':first'))
          store.previews.delete(id)
      }
      page.once('close', close)
      if (page.isClosed()) close()
    } catch (e) {
      previews.delete(key)
      if (!previews.has(id) && !previews.has(id + ':original') && !previews.has(id + ':first'))
        store.previews.delete(id)
      throw e
    }
  })
  expose('frame', async (id, v, c, s) => frame(store.job(id).output, v, c, s))
  expose('buttonFrames', async (id, v, c, s) => buttonFrames(store.job(id).output, v, c, s))
  expose('reveal', async (id, kind) => {
    if (kind === 'play' || kind === 'report') await materializeVersion(join(store.job(id).output, 'play'))
    const path = await artifact(store.job(id).output, kind)
    if (process.platform === 'win32' && (kind === 'patch' || kind === 'config')) {
      const child = spawn(join(process.env.SystemRoot!, 'System32', 'notepad.exe'), [path], {
        stdio: 'ignore',
        windowsHide: false,
      })
      await new Promise<void>((res, rej) => {
        child.once('error', rej)
        child.once('spawn', res)
      })
      child.unref()
      return
    }
    const error = await shell.openPath(path)
    if (error) throw Error(error)
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_w, _p, callback) => callback(false))
  win.once('ready-to-show', () => win.show())
  let closing = false
  win.on('close', (e) => {
    cancel?.abort()
    if (!store.active) return
    e.preventDefault()
    if (closing) return
    const canResume = !workshop.active && !!store.data.jobs[0]?.workflow
    const choice = dialog.showMessageBoxSync(win, {
      title: 'GameEvolve',
      message: workshop.active
        ? '停止本地检查或录制并退出？未保存的演示不会保留。'
        : canResume
          ? '停止并退出？已保存的计划和回答可在下次打开时继续。'
          : '正在执行迭代，停止任务并退出？',
      detail: canResume ? '未执行的排队消息不会自动补发。' : undefined,
      buttons: ['继续运行', '停止并退出'],
      cancelId: 0,
      defaultId: 0,
    })
    if (choice === 1) {
      closing = true
      workshop.cancel()
      void store.stop().finally(() => win.destroy())
    }
  })
  void win.loadFile(join(root, 'dist/ui/index.html'))
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.setAppUserModelId('GameEvolve.Desktop')
  app.on('second-instance', () => {
    const w = BrowserWindow.getAllWindows()[0]
    w?.restore()
    w?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app
    .whenReady()
    .then(async () => {
      if (dataLocation().source === 'default')
        await migrate(storage!, legacyProfile, (raw) => {
          const data = savedState.parse(raw)
          return {
            ...data,
            prefs: data.prefs ?? {
              ...defaults,
              theme: data.theme ?? defaults.theme,
              selectedModel: data.selectedModel ?? '',
            },
          }
        })
      start()
    })
    .catch((err) => {
      dialog.showErrorBox('GameEvolve', String(err))
      app.quit()
    })
}
