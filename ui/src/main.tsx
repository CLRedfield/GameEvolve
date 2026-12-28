import { requestLimit } from '../../src/messages.js'
import { controlsFor, selectable } from './ModelControls.js'
import { z } from 'zod'
import { skillOptionsSchema } from '../../src/skill-options.js'
import { strategySchema } from '../../src/agent/contracts.js'
import { playModeSchema } from '../../src/agent/play-policy.js'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  SquarePen,
  BookOpen,
  Pin,
  MoreHorizontal,
  Archive,
  Search,
  History,
  PanelLeft,
  FolderOpen,
  Folder,
  Plus,
  X,
  Settings2,
  ArrowUpRight,
  ChevronDown,
  MessagesSquare,
  UserRound,
  ChevronRight,
  ListEnd,
} from 'lucide-react'
import {
  api,
  active,
  leaf,
  title,
  message,
  Dialog,
  Mark,
  Status,
  nameOf,
  type Task,
  type Job,
  type Model,
} from './common.js'
import type { Snapshot } from '../../src/desktop/shared.js'
import { defaults, newTask, refreshDraft, type Preferences } from '../../src/desktop/preferences.js'
import { selectedFields, thinkingSchema, imageModeSchema } from '../../src/model-controls.js'
import { swatches } from './settings/controls.js'
import { Studio, StudioContext } from './Studio.js'
import { forgetImages, moveImages } from './References.js'
import { Compose } from './Compose.js'
import { Settings } from './Settings.js'
import { listenToModel } from './RunActivity.js'
import { Conversation } from './Conversation.js'
import type { Action, Book } from '../../src/routes.js'
import { Organize } from './Library.js'
import { threadsOf, readDrafts, draftKey, type Thread, type Draft } from './threads.js'
import './style.css'
import './workspace.css'

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})
const caption = (job: Job) =>
  (job.parent && job.task.feedback) || job.task.goal || job.task.feedback || title(job)
const projectOf = (j: Job) => j.originalSite || j.task.site
const projectLabel = (j: Job) => j.workflow?.production?.design.title || leaf(projectOf(j)) || '仅聊天'
function filterJobs(jobs: (Job & { searchLabel?: string })[], text: string) {
  const query = text.trim().toLowerCase()
  if (!query) return jobs
  const matches = (field: string) => field.toLowerCase().includes(query)
  return jobs.filter(
    (j) =>
      [
        j.task.site,
        title(j),
        nameOf(j),
        j.task.feedback ?? '',
        j.answer ?? '',
        j.outcome ?? '',
        j.notes ?? '',
        j.workflow?.question?.prompt ?? '',
        j.originalSite ?? '',
        j.searchLabel ?? '',
      ].some(matches) ||
      j.workflow?.answers.some(({ question, answer }) => matches(question.prompt) || matches(answer)) ||
      j.workflow?.steps.some(({ title }) => matches(title)) ||
      j.messages?.some((note) => note.state !== 'sent' && matches(note.text)),
  )
}
function QuickFind({ jobs, close, show }: { jobs: Job[]; close: () => void; show: (id: string) => void }) {
  const [query, search] = useState('')
  const [selected, highlight] = useState(0)
  const items = filterJobs(jobs, query).slice(0, 8)
  const choose = (id: string) => {
    close()
    show(id)
  }
  return (
    <Dialog title="搜索会话" close={close}>
      <label className="searchbar quick">
        <Search />
        <input
          type="search"
          placeholder="搜索会话、版本、提示词或总结"
          value={query}
          onChange={(e) => {
            search(e.target.value)
            highlight(0)
          }}
          onKeyDown={(e) => {
            if (!items.length || e.nativeEvent.isComposing) return
            if (e.key === 'Enter' && items[selected]) choose(items[selected].id)
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              highlight((selected + items.length + (e.key === 'ArrowDown' ? 1 : -1)) % items.length)
            }
          }}
        />
      </label>
      {items.map((j, i) => (
        <button
          key={j.id}
          className={'nav ' + (selected === i ? 'on' : '')}
          onMouseMove={() => highlight(i)}
          onClick={() => choose(j.id)}
        >
          <Status job={j} />
          <span>{caption(j)}</span>
          <kbd>{dateFormat.format(j.started)}</kbd>
        </button>
      ))}
      {!items.length && <p>{jobs.length ? '没有匹配的任务。' : '还没有运行记录。'}</p>}
      <hr />
      <button className="flat" onClick={() => choose('history')}>
        查看运行历史
        <ChevronRight />
      </button>
    </Dialog>
  )
}
function HistoryView({
  jobs,
  show,
  create,
}: {
  jobs: Job[]
  show: (id: string) => void
  create: () => void
}) {
  const [query, search] = useState('')
  const filtered = filterJobs(jobs, query)
  return (
    <section className="sheet appear">
      <div className="row">
        <h1>运行历史</h1>
        <div className="grow" />
        <button className="primary" onClick={create}>
          <Plus />
          新建对话
        </button>
      </div>
      <label className="searchbar">
        <Search />
        <input
          autoFocus
          type="search"
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder="搜索项目、任务、消息或状态"
        />
      </label>
      {filtered.length ? (
        filtered.map((job) => (
          <button className="history-line" key={job.id} onClick={() => show(job.id)}>
            <Status job={job} />
            <div>
              <strong>{caption(job)}</strong>
              <small>
                {projectLabel(job)} · {nameOf(job)}
              </small>
            </div>
            <time>{dateFormat.format(job.started)}</time>
            <ChevronRight />
          </button>
        ))
      ) : (
        <div className="empty">
          <History />
          <h3>{query ? '没有找到匹配的任务' : '还没有运行记录'}</h3>
          <p>{query ? '试试其他关键词。' : '第一次运行后，就能在这里查看回放与版本记录。'}</p>
        </div>
      )}
    </section>
  )
}

// Only restore a new draft, never elevate a persisted path to a project or
// configuration grant. Preserve a read-only round count and any file list.
const savedCompose = z.object({
  site: z.string().max(4096),
  goal: z.string().max(requestLimit),
  feedback: z.string().max(requestLimit).optional(),
  mode: z.enum(['pi', 'local', 'init']),
  chat: z.boolean().optional(),
  create: z.boolean().optional(),
  rounds: z.int().min(0).max(20).optional(),
  stopAfter: z.int().min(1).max(10).optional(),
  budgetMinutes: z.int().min(1).max(1440).optional(),
  timeout: z.int().min(1).max(3600).optional(),
  width: z.int().min(240).max(4096).optional(),
  height: z.int().min(200).max(4096).optional(),
  browser: z.enum(['chrome', 'msedge', 'chromium']).optional(),
  video: z.boolean().optional(),
  entry: z.string().max(4096).optional(),
  state: z.string().max(120).optional(),
  edit: z.array(z.string().max(4096)).max(64).optional(),
  preferences: z.string().max(2000).optional(),
  design: z.enum(['keep', 'reset', 'auto']).optional(),
  strategy: strategySchema.optional(),
  playMode: playModeSchema.optional(),
  skillOptions: skillOptionsSchema.optional(),
  imageMode: imageModeSchema.optional(),
  provider: z.string().min(1).max(120).optional(),
  model: z.string().min(1).max(180).optional(),
  thinking: thinkingSchema.optional(),
  subscriptionOnly: z.boolean().optional(),
  needsConfig: z.boolean().optional(),
})
function loadCompose(prefs: Preferences, sites: string[], notice?: (text: string) => void) {
  try {
    const raw = JSON.parse(localStorage.getItem('ge.compose') ?? 'null')
    if (raw == null) return
    const { needsConfig, ...saved } = savedCompose.parse(raw)
    const valid = !needsConfig && (!saved.site || sites.includes(saved.site))
    if (!valid)
      notice?.(
        needsConfig
          ? '已找回草稿。请重新选择项目和配置文件，原设置没有自动授权。'
          : '已找回草稿，请重新选择项目。',
      )
    const form: Task = valid
      ? { ...newTask(prefs), ...saved }
      : {
          ...newTask(prefs),
          goal: saved.goal,
          feedback: saved.feedback,
          rounds: 0,
          mode: saved.mode,
        }
    if (prefs.localOnly && form.mode === 'pi') {
      form.mode = 'local'
      delete form.chat
      delete form.create
    }
    if (prefs.imageMode === 'off') form.imageMode = 'off'
    return form
  } catch {
    notice?.('上次的草稿设置不完整，已恢复默认值。')
    return undefined
  }
}
function App() {
  const [state, sync] = useState<Snapshot>({ prefs: defaults, sites: [], jobs: [] })
  const [studio, openStudio] = useState<Parameters<typeof Studio>[0]['request']>()
  const [page, navigate] = useState('new')
  const [focus, inspect] = useState<string>()
  const [parent, lineage] = useState<string>()
  const [task, set] = useState<Task>(() => newTask(defaults))
  const [settings, configure] = useState<'account' | 'appearance' | 'privacy' | null>(null)
  const [preview, visualize] = useState<Preferences>()
  const [finding, find] = useState(false)
  const [rail, expand] = useState(true)
  const [models, load] = useState<Model[]>([])
  const [modelError, connectionError] = useState('')
  const [toast, alert] = useState('')
  const [starting, lock] = useState(false)
  const [drafts, setDrafts] = useState(readDrafts)
  const [collapsed, fold] = useState<Set<string>>(() => new Set())
  const [manager, organize] = useState<string>()
  const [ready, setReady] = useState(false)
  const { jobs, sites, prefs } = state
  const [version, setVersion] = useState('')
  const { theme, accent, density, quietMotion } = preview ?? prefs
  const blank = (site = '') => newTask(prefs, site)
  const live = jobs.find(active)
  const threads = useMemo(() => threadsOf(jobs, state.books), [jobs, state.books])
  const visible = useMemo(() => {
    const labels = new Map<string, string>()
    for (const t of threads.values())
      for (const path of t.paths.values())
        for (const j of path) labels.set(j.id, t.title + ' ' + (t.book.marks[j.id] ?? ''))
    return jobs.filter((j) => labels.has(j.id)).map((j) => ({ ...j, searchLabel: labels.get(j.id) }))
  }, [jobs, threads])
  const thread = threads.get(page)
  const job = thread?.latest
  const draftId = thread
    ? thread.route.id + (focus && thread.turns.some((t) => t.id === focus && t !== job) ? ':' + focus : '')
    : ''
  const waiting = live?.messages?.filter((m) => m.kind === 'followup' && m.state === 'pending').length ?? 0
  const go = (destination: string, turn?: string) => {
    navigate(destination)
    inspect(turn)
  }
  const manage = async (id: string, action: Action) => {
    const book = await api.manage(id, action)
    sync((s) => ({ ...s, books: { ...s.books, [id]: book } }))
    if (['switch', 'main', 'fork', 'rewind', 'restore'].includes(action.kind)) go(id)
  }
  const forgetThread = async (t: Thread) => {
    if (!(await api.forgetThread(t.id))) return
    organize(undefined)
    const ids = new Set(t.book.routes.map((r) => r.id))
    for (const job of t.index.values()) if (job.threadId === t.id) forgetImages(job.id)
    setDrafts((old) => new Map([...old].filter(([key]) => !ids.has(key.split(':')[0]))))
    sync((s) => {
      const books = { ...s.books }
      delete books[t.id]
      return { ...s, books, jobs: s.jobs.filter((j) => j.threadId !== t.id) }
    })
    if (page === t.id || (parent && t.index.get(parent)?.threadId === t.id)) compose(blank())
  }
  const show = async (id: string) => {
    if (id === 'history') return go(id)
    const item = jobs.find((j) => j.id === id)
    const target = item && threads.get(item.threadId ?? item.id)
    if (!target) return alert('这次运行已不在历史记录中。')
    const path = target.turns.includes(item!)
      ? target.route
      : target.book.routes.find((r) => target.paths.get(r.id)?.includes(item!))
    if (!path) return alert('这是已替换的版本，请在分支菜单中恢复。')
    if (path.id !== target.route.id) await manage(target.id, { kind: 'switch', id: path.id })
    go(target.id, path.tip === id ? undefined : id)
  }
  const rememberDraft = (id: string, patch: Partial<Draft>, sent?: string) => {
    setDrafts((before) => {
      const prior = before.get(id) ?? { text: '' }
      if (sent !== undefined && prior.text !== sent) return before
      const next = new Map(before)
      next.delete(id)
      const draft = { ...prior, ...patch }
      if (Object.values(draft).some((v) => v !== undefined && v !== '' && v !== false)) next.set(id, draft)
      return next
    })
  }
  const connected = models.some(selectable)
  const refresh = useCallback(async () => {
    try {
      load(await api.models())
      connectionError('')
    } catch (e) {
      connectionError(message(e))
    }
  }, [])
  // A track event can precede the IPC response. Never replace a newer progress
  // snapshot with the initial job or reorder turns on a late parent update.
  const update = useCallback((job: Job, book?: Book, initial = false) => {
    sync((s) => {
      const exists = s.jobs.some((j) => j.id === job.id)
      if (initial && exists) return s
      return {
        ...s,
        books: book ? { ...s.books, [job.threadId ?? job.id]: book } : s.books,
        jobs: exists ? s.jobs.map((j) => (j.id === job.id ? job : j)) : [job, ...s.jobs],
      }
    })
  }, [])
  useEffect(() => {
    try {
      if (drafts.size) localStorage.setItem(draftKey, JSON.stringify([...drafts]))
      else localStorage.removeItem(draftKey)
    } catch {
      alert('本机草稿空间不足，当前草稿仅保存在窗口中。')
    }
  }, [drafts])
  useEffect(() => {
    const reject = (e: PromiseRejectionEvent) => {
      e.preventDefault()
      alert(message(e.reason))
    }
    window.addEventListener('unhandledrejection', reject)
    void api
      .info()
      .then((info) => setVersion(info.version))
      .catch(() => {})
    void api.snapshot().then((snapshot) => {
      const { prefs, sites } = snapshot
      sync(snapshot)
      expand(prefs.sidebar)
      const latest = snapshot.jobs[0]
      if (prefs.startup === 'resume' && latest) go(latest.threadId ?? latest.id)
      if (prefs.startup === 'history') go('history')
      set(loadCompose(prefs, sites, alert) ?? newTask(prefs, prefs.startup === 'project' ? sites[0] : ''))
      setReady(true)
    })
    const off = api.track(update)
    const stopProgress = listenToModel()
    void refresh()
    return () => {
      off()
      stopProgress()
      window.removeEventListener('unhandledrejection', reject)
    }
  }, [refresh, update])
  useEffect(() => {
    const system = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      document.documentElement.dataset.theme =
        theme === 'system' ? (system.matches ? 'dark' : 'light') : theme
    }
    apply()
    system.addEventListener('change', apply)
    return () => system.removeEventListener('change', apply)
  }, [theme])
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--accent', swatches[accent][1])
    root.dataset.density = density
    root.dataset.motion = quietMotion ? 'reduce' : 'auto'
  }, [accent, density, quietMotion])
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => alert(''), 6200)
      return () => clearTimeout(t)
    }
  }, [toast])
  useEffect(() => {
    if (!ready || parent || page !== 'new') return
    try {
      if (task.goal || task.feedback)
        localStorage.setItem(
          'ge.compose',
          JSON.stringify(
            savedCompose.parse({
              ...task,
              goal: task.goal ?? '',
              needsConfig: !!task.config,
              chat: task.mode === 'pi' && task.chat,
            }),
          ),
        )
      else localStorage.removeItem('ge.compose')
    } catch (error) {
      if (!(error instanceof z.ZodError)) alert('本机无法持久保存新消息草稿。')
    }
  }, [page, task, ready, parent])
  const preferences = async (next: Preferences, outputBase?: string) => {
    await api.preferences(next, outputBase)
    sync((s) => ({ ...s, prefs: next, outputBase }))
    set((task) => refreshDraft(task, prefs, next, !!parent))
    if (prefs.sidebar !== next.sidebar) expand(next.sidebar)
    if (prefs.localOnly !== next.localOnly) void refresh()
  }
  const compose = (draft: Task, origin?: string) => {
    lineage(origin)
    set(draft)
    go('new')
  }
  const create = () => {
    const saved = loadCompose(prefs, sites)
    if (!parent && (task.goal || task.feedback) && (page === 'new' || saved)) return go('new')
    const site = thread ? projectOf(thread.latest) : task.site
    compose(saved ?? blank(sites.includes(site) ? site : ''))
  }
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') || !(e.ctrlKey || e.metaKey)) return
      switch (e.key.toLowerCase()) {
        case 'b':
          expand((s) => !s)
          break
        case 'n':
          create()
          break
        case 'l':
          document
            .querySelector<HTMLTextAreaElement>('.composer textarea,.conversation-footer textarea')
            ?.focus()
          break
        case 'k':
          find(true)
          break
        case ',':
          configure('appearance')
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [task, prefs, thread, parent, page, sites])
  const pickSite = (site: string) => {
    const attaching = !!parent && !jobs.find((j) => j.id === parent)?.task.site
    if (page === 'new') {
      if (site !== task.site)
        compose(
          !task.site
            ? { ...task, site }
            : {
                ...blank(site),
                mode: task.mode,
                create: task.create,
                goal: task.goal,
                browser: task.browser,
                rounds: task.rounds,
                budgetMinutes: task.budgetMinutes,
                timeout: task.timeout,
                skillOptions: task.skillOptions,
                provider: task.provider,
                model: task.model,
                subscriptionOnly: task.subscriptionOnly,
                thinking: task.thinking,
                imageMode: task.imageMode,
                strategy: task.strategy,
                playMode: task.playMode,
                chat: task.chat,
              },
          attaching ? parent : undefined,
        )
    } else {
      compose(blank(site))
    }
  }
  const rememberSite = (site: string) =>
    sync((s) => ({ ...s, sites: [site, ...s.sites.filter((x) => x !== site)].slice(0, 24) }))
  const pick = async (origin?: Job, draft?: Draft) => {
    const site = await api.chooseSite()
    if (!site) return
    rememberSite(site)
    if (!origin) return pickSite(site)
    const controls = draft?.controls ?? controlsFor(origin.task, prefs, models, true)
    compose(
      {
        ...blank(site),
        mode: prefs.localOnly ? 'local' : 'pi',
        goal: draft?.text || undefined,
        timeout: origin.task.timeout ?? prefs.timeout,
        budgetMinutes: origin.task.budgetMinutes ?? prefs.budgetMinutes ?? undefined,
        ...(controls && {
          ...selectedFields(controls.selectedModel),
          thinking: controls.thinking,
          subscriptionOnly: controls.subscriptionOnly,
        }),
      },
      origin.id,
    )
  }
  const forget = async (site: string) => {
    await api.forget(site)
    sync((s) => ({ ...s, sites: s.sites.filter((x) => x !== site) }))
    if (site === task.site) {
      forgetImages(parent ?? 'new')
      set(blank())
      lineage(undefined)
    }
  }
  const launch = async (input: Task, images?: string[]) => {
    if (starting || live) return
    lock(true)
    try {
      const created = await api.start(input, parent, images)
      if (!created) return
      alert('')
      const prior = parent && jobs.find((j) => j.id === parent)
      const route = prior ? threads.get(prior.threadId ?? prior.id)?.route : undefined
      const routeId = route && route.tip === parent ? route.id : created.id
      const key = parent ?? 'new'
      if (input.mode !== 'pi') {
        // A local scan never sends the hidden online editor or its images.
        // Keep them visible as an unsent draft, without switching online.
        const photos = moveImages(key, created.id)
        if (task.goal || photos) {
          rememberDraft(routeId, {
            text: task.goal ?? '',
            mode: 'local',
            rounds: task.rounds,
            controls: controlsFor(task, prefs, models, false),
            skillOptions: task.skillOptions,
          })
          alert(
            prefs.localOnly
              ? '本地检查没有发送问题或参考图，草稿已保留。'
              : '本地检查不发送问题或参考图。草稿已保留，切换到「自动」后可以继续。',
          )
        }
      } else {
        forgetImages(key)
        if (prior && !prior.task.site && route && route.tip === parent)
          rememberDraft(route.id, { text: '' }, task.goal)
      }
      if (!parent) localStorage.removeItem('ge.compose')
      update(created, undefined, true)
      go(created.threadId ?? created.id)
    } finally {
      lock(false)
    }
  }
  const recent = ({ id, latest: j, title, route, book }: Thread) => (
    <div key={id} className="project thread-item">
      <button title={title} className={'nav ' + (page === id ? 'on' : '')} onClick={() => go(id)}>
        {active(j) ? <Status job={j} /> : book.pinned ? <Pin /> : null}
        <span>{title}</span>
        {j.workflow?.question && (active(j) || j.status === 'stopped' || j.status === 'failed') ? (
          <small className="queue-count awaiting">待回答</small>
        ) : j.workflow?.paused && active(j) ? (
          <small className="queue-count">已暂停</small>
        ) : j.id === live?.id && waiting > 0 ? (
          <small className="queue-count">
            <ListEnd />
            {waiting}
          </small>
        ) : drafts.get(route.id)?.text.trim() ? (
          <small className="queue-count">草稿</small>
        ) : (
          <small className="thread-date" title={nameOf(j)}>
            {j.status === 'failed'
              ? '中断'
              : new Date(j.started).toDateString() === new Date().toDateString()
                ? new Date(j.started).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
                : new Date(j.started).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}
          </small>
        )}
      </button>
      <button
        className="icon remove"
        title="管理会话"
        aria-label={'管理会话：' + title}
        onClick={() => organize(id)}
      >
        <MoreHorizontal />
      </button>
    </div>
  )
  const ordered = [...threads.values()].sort((a, b) => Number(!!b.book.pinned) - Number(!!a.book.pinned))
  const archived = ordered.filter((t) => t.book.archived)
  const pinned = ordered.filter((t) => !t.book.archived && t.book.pinned)
  const groups = new Map<string, Thread[]>(sites.map((site) => [site, []]))
  const other: Thread[] = []
  for (const t of ordered) {
    if (!t.book.archived && !t.book.pinned) (groups.get(projectOf(t.latest)) ?? other).push(t)
  }
  const last = ordered.find((t) => !t.book.archived && t.latest.id === jobs[0]?.id)
  const interrupted =
    last &&
    ['failed', 'stopped'].includes(last.latest.status) &&
    (!task.site || task.site === projectOf(last.latest))
      ? {
          title: last.title,
          hint: last.latest.workflow ? '上次中断 · 可继续' : '上次中断 · 查看',
          show: () => go(last.id),
        }
      : undefined
  const managed = manager ? threads.get(manager) : undefined
  return (
    <StudioContext.Provider value={openStudio}>
      <div className={'desktop ' + (rail ? '' : 'compact')}>
        {rail && (
          <aside>
            <div className="brand drag">
              <Mark />
              GameEvolve
              {version && (
                <small className="build-version" title="当前运行版本">
                  v{version}
                </small>
              )}
            </div>
            <nav>
              <button className={'nav ' + (page === 'new' ? 'on' : '')} onClick={create}>
                <SquarePen />
                新建对话<kbd>Ctrl N</kbd>
              </button>
              <button className="nav" onClick={() => find(true)}>
                <Search />
                搜索会话<kbd>Ctrl K</kbd>
              </button>
              <button className={'nav ' + (page === 'history' ? 'on' : '')} onClick={() => go('history')}>
                <History />
                运行历史
              </button>
            </nav>
            <div className="railscroll">
              {!!pinned.length && (
                <>
                  <div className="section-head">置顶</div>
                  {pinned.map(recent)}
                </>
              )}
              <div className="section-head">
                项目
                <button title="打开项目" aria-label="打开项目" className="icon" onClick={() => pick()}>
                  <Plus />
                </button>
              </div>
              {!sites.length && (
                <button className="nav subtle-text" onClick={() => pick()}>
                  <FolderOpen />
                  打开项目目录
                </button>
              )}
              {[...groups].map(([site, items]) => {
                const closed = collapsed.has(site)
                return (
                  <div className="site-group" key={site}>
                    <div
                      className={'project site ' + (site === task.site && page === 'new' ? 'current' : '')}
                    >
                      <button
                        className="nav"
                        title={site}
                        aria-expanded={items.length ? !closed : undefined}
                        onClick={() =>
                          items.length
                            ? fold((prev) => {
                                const next = new Set(prev)
                                if (closed) next.delete(site)
                                else next.add(site)
                                return next
                              })
                            : pickSite(site)
                        }
                      >
                        {items.length && !closed ? <ChevronDown /> : <Folder />}
                        <span>{leaf(site)}</span>
                      </button>
                      <div className="site-actions">
                        <button
                          className="icon"
                          title={'在 ' + leaf(site) + ' 新建对话'}
                          onClick={() => pickSite(site)}
                        >
                          <SquarePen />
                        </button>
                        <button title="仅从最近项目中移除" className="icon" onClick={() => forget(site)}>
                          <X />
                        </button>
                      </div>
                    </div>
                    {!closed && items.map(recent)}
                  </div>
                )
              })}
              {!!other.length && (
                <>
                  <div className="section-head">
                    <span>
                      <MessagesSquare /> 对话
                    </span>
                  </div>
                  {other.map(recent)}
                </>
              )}
              {!!archived.length && (
                <details className="archive">
                  <summary>
                    <Archive />
                    已归档 · {archived.length}
                  </summary>
                  {archived.map(recent)}
                </details>
              )}
            </div>
            <div className="foot">
              <button className="nav" onClick={() => openStudio({ job: job?.task.site ? job : undefined })}>
                <BookOpen />
                经验与技能
              </button>
              <button className="nav" aria-label="设置" onClick={() => configure('appearance')}>
                <Settings2 />
                设置<kbd>Ctrl ,</kbd>
              </button>
              <button className="account" onClick={() => configure(prefs.localOnly ? 'privacy' : 'account')}>
                <span className="avatar" data-connected={connected && !prefs.localOnly}>
                  <UserRound />
                </span>
                <div>
                  <strong>{prefs.localOnly ? '仅本地模式' : connected ? '已配置模型' : '连接模型'}</strong>
                  <small>
                    {prefs.localOnly
                      ? '已禁用在线任务'
                      : connected
                        ? models.filter(selectable).length + ' 个可选模型'
                        : '添加 API 或登录账号'}
                  </small>
                </div>
                {connected ? <ChevronRight /> : <ArrowUpRight />}
              </button>
            </div>
          </aside>
        )}
        <main>
          <header className="row drag">
            <button className="icon" title="切换侧边栏  Ctrl B" onClick={() => expand((s) => !s)}>
              <PanelLeft />
            </button>
            {thread ? (
              <>
                {job && projectOf(job) && (
                  <>
                    <span title={projectOf(job)}>{projectLabel(job)}</span>
                    <ChevronRight size={14} />
                  </>
                )}
                <span className="thread-title" title={thread.title}>
                  {thread.title}
                </span>
                <button className="icon" title="管理会话" onClick={() => organize(thread.id)}>
                  <MoreHorizontal />
                </button>
              </>
            ) : page === 'new' ? (
              parent ? (
                <button className="flat" title="返回原会话" onClick={() => show(parent)}>
                  <MessagesSquare /> 返回会话
                </button>
              ) : (
                <span>新建对话</span>
              )
            ) : (
              <span>运行历史</span>
            )}
            <div className="grow" />
            {live && live.id !== job?.id && (
              <button className="flat" onClick={() => show(live.id)}>
                <Status job={live} />
                {live.workflow?.question
                  ? '有问题待回答'
                  : live.workflow?.paused
                    ? '返回已暂停任务'
                    : '返回运行任务'}
              </button>
            )}
            {!rail && (
              <>
                <button className="icon" title="新建对话  Ctrl N" onClick={create}>
                  <SquarePen />
                </button>
                <button className="icon" title="搜索会话  Ctrl K" onClick={() => find(true)}>
                  <Search />
                </button>
                <button className="icon" title="设置" onClick={() => configure('appearance')}>
                  <Settings2 />
                </button>
              </>
            )}
          </header>
          <div className="content" key={page}>
            {thread ? (
              <Conversation
                models={models}
                key={thread.route.id}
                thread={thread}
                onExport={rememberSite}
                attach={(job, draft) => pick(job, draft)}
                settings={() => configure(prefs.localOnly ? 'privacy' : 'account')}
                manage={(action) => manage(thread.id, action)}
                notify={alert}
                focus={focus}
                show={show}
                again={compose}
                prefs={prefs}
                blocked={starting || (!!live && job !== live)}
                draft={drafts.get(draftId) ?? { text: '' }}
                write={(patch, sent) => rememberDraft(draftId, patch, sent)}
                created={(child) => {
                  update(child, undefined, true)
                  inspect((turn) => (turn === focus ? undefined : turn))
                }}
              />
            ) : page === 'history' ? (
              <HistoryView jobs={visible} show={show} create={create} />
            ) : (
              <Compose
                task={task}
                set={set}
                models={models}
                busy={!!live || starting}
                example={async () => {
                  if (starting || live) return
                  lock(true)
                  try {
                    const demo = await api.example()
                    update(demo, undefined, true)
                    go(demo.threadId ?? demo.id)
                  } finally {
                    lock(false)
                  }
                }}
                onRun={launch}
                alert={alert}
                pick={() => pick()}
                sites={sites}
                selectSite={pickSite}
                recent={interrupted}
                prefs={prefs}
                settings={() => configure(prefs.localOnly ? 'privacy' : 'account')}
                parent={parent}
              />
            )}
          </div>
        </main>
        {studio && (
          <Studio
            request={studio}
            prefs={prefs}
            close={() => openStudio(undefined)}
            changed={(next) => sync((s) => ({ ...s, prefs: next }))}
          />
        )}
        {settings && (
          <Settings
            initial={settings}
            state={state}
            save={preferences}
            preview={visualize}
            busy={!!live || starting}
            onClear={(kind) => {
              sync((s) => ({ ...s, [kind]: [] }))
              if (kind === 'jobs') {
                setDrafts(new Map())
                forgetImages()
                localStorage.removeItem('ge.compose')
                sync((s) => ({ ...s, books: {} }))
                if (job || parent) compose(blank())
                else set(blank())
              } else if (!parent) set(blank())
            }}
            refresh={refresh}
            models={models}
            close={() => {
              visualize(undefined)
              configure(null)
            }}
            error={modelError}
          />
        )}
        {managed && (
          <Organize
            disabled={!!live}
            forget={() => forgetThread(managed)}
            thread={managed}
            manage={(action) => manage(managed.id, action)}
            close={() => organize(undefined)}
          />
        )}
        {finding && <QuickFind jobs={visible} close={() => find(false)} show={show} />}
        {toast && (
          <button role="alert" className="toast" onClick={() => alert('')}>
            {toast}
            <X />
          </button>
        )}
      </div>
    </StudioContext.Provider>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
