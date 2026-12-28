import { useEffect, useState } from 'react'
import { Archive, BookOpen, GitBranch, Palette, Pin, SplitSquareHorizontal, Undo2, Star } from 'lucide-react'
import { active, api, Dialog, message, title, type Job, type Result } from './common.js'
import type { Draft, WriteDraft, Thread, Manage } from './threads.js'
import { routeName, playable, promptText } from '../../src/routes.js'
import { ProjectDesk } from './workshop/ProjectDesk.js'
import { Knowledge } from './Workflow.js'
import { VersionCompare } from './VersionCompare.js'
import './library.css'

type Tools = { thread: Thread; manage: Manage; close: () => void }
export function Organize({
  thread,
  manage,
  close,
  forget,
  disabled,
}: Tools & { forget: () => void; disabled: boolean }) {
  const { book, id } = thread
  const [name, set] = useState(thread.title)
  return (
    <Dialog title="管理会话" close={close}>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault()
          await manage({ kind: 'title', id, text: name })
          close()
        }}
      >
        <label className="stack">
          会话名称
          <input
            autoFocus
            maxLength={100}
            value={name}
            onChange={(e) => set(e.target.value)}
            placeholder="留空自动命名"
          />
        </label>
        <div className="row wrap">
          <button type="button" className="flat" onClick={() => manage({ kind: 'pin', value: !book.pinned })}>
            <Pin />
            {book.pinned ? '取消置顶' : '置顶会话'}
          </button>
          <button
            type="button"
            disabled={active(thread.latest)}
            className="flat"
            onClick={async () => {
              await manage({ kind: 'archive', value: !book.archived })
              close()
            }}
          >
            <Archive />
            {book.archived ? '取消归档' : '归档会话'}
          </button>
          <div className="grow" />
          <button className="primary">保存</button>
        </div>
        <small>{thread.latest.originalSite || thread.latest.task.site || '仅聊天'}</small>
        <div className="row">
          <small>
            {book.routes.length} 条路线 ·{' '}
            {[...thread.index.values()].filter((j) => j.threadId === thread.id).length} 条记录（含可恢复版本）
          </small>
          <div className="grow" />
          <button disabled={disabled} type="button" className="flat" onClick={forget}>
            移除整个会话
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function Routes({ thread, manage, close, show }: Tools & { show: (id: string) => void }) {
  const { book, route, turns } = thread
  const [name, set] = useState(route.name)
  const locked = active(thread.latest)
  const marks = turns.filter((j) => book.marks[j.id])
  return (
    <Dialog title="分支与版本" close={close}>
      <div className="form routes">
        {book.routes.map((r) => {
          const path = thread.paths.get(r.id)!
          const tip = path.at(-1)!
          return (
            <div className="row route" key={r.id}>
              <button
                className={'nav ' + (r === route ? 'on' : '')}
                disabled={locked}
                onClick={async () => {
                  await manage({ kind: 'switch', id: r.id })
                  close()
                }}
              >
                <GitBranch />
                <span>
                  {routeName(book, r)}
                  <small>
                    {path.length} 条 · {book.marks[r.tip] || promptText(tip) || title(tip)}
                  </small>
                </span>
              </button>
              {r.id !== book.main && (
                <button
                  className="flat"
                  disabled={locked}
                  onClick={async () => {
                    await manage({ kind: 'main', id: r.id })
                    close()
                  }}
                >
                  设为主线
                </button>
              )}
            </div>
          )
        })}
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault()
            await manage({ kind: 'rename', id: route.id, text: name })
            close()
          }}
        >
          <input
            className="grow"
            aria-label="分支名称"
            value={name}
            onChange={(e) => set(e.target.value)}
            maxLength={100}
          />
          <button disabled={!name.trim()} className="subtle">
            重命名当前分支
          </button>
        </form>
        {!!marks.length && (
          <div>
            <h3>收藏的版本</h3>
            {marks.map((j) => (
              <button
                className="nav"
                key={j.id}
                onClick={() => {
                  close()
                  show(j.id)
                }}
              >
                <Star />
                <span>{book.marks[j.id]}</span>
              </button>
            ))}
          </div>
        )}
        {!!route.undo.length && (
          <div>
            <h3>恢复编辑或回退前的路线</h3>
            <small>仅切换到旧记录，不会重新运行。当前路线也会保留在此处。</small>
            {[...new Set(route.undo)].reverse().map((id) => {
              const job = thread.index.get(id)
              return (
                job && (
                  <button
                    className="nav"
                    disabled={locked}
                    key={id}
                    onClick={async () => {
                      await manage({ kind: 'restore', id })
                      close()
                    }}
                  >
                    <Undo2 />
                    <span>{book.marks[id] || promptText(job) || title(job)}</span>
                    <kbd>{new Date(job.started).toLocaleString('zh-CN')}</kbd>
                  </button>
                )
              )
            })}
          </div>
        )}
      </div>
    </Dialog>
  )
}

function Design({
  turns,
  draft,
  write,
  close,
  locked,
}: {
  turns: Job[]
  draft: Draft
  write: WriteDraft
  close: () => void
  locked: boolean
}) {
  const version = turns.findLast((j) => playable(j) || (j.task.mode === 'init' && j.status === 'passed'))
  const memory = turns.findLast((j) => j.notes || j.forkRound)?.notes
  const [result, load] = useState<Result>()
  const [error, fail] = useState('')
  const [mode, setMode] = useState(draft.design)
  const [notes, setNotes] = useState(draft.preferences)
  useEffect(() => {
    if (!version) return
    let disposed = false
    api
      .summary(version.id)
      .then((r) => {
        if (!disposed) {
          load(r)
          if (r.error) fail(r.error)
        }
      })
      .catch((e) => {
        if (!disposed) fail(message(e))
      })
    return () => {
      disposed = true
    }
  }, [version?.id])
  const style = result?.style
  return (
    <Dialog title="项目设计" close={close}>
      <div className="form design-sheet">
        {error && <p role="alert">{error}</p>}
        {style?.name ? (
          <>
            <div>
              <h3>
                {style.name} · v{style.version ?? 1}
                {result?.locked ? ' · 已锁定' : ' · 沿用中'}
              </h3>
              <p>{style.brief}</p>
            </div>
            <small>
              {result?.hasReference ? '已有参考图' : '无参考图'} · {result?.coverage?.scenes ?? 0} 个场景 ·{' '}
              {result?.coverage?.steps ?? 0} 个步骤
            </small>
            <details>
              <summary>设计规范 · {style.rules?.length}</summary>
              <ul>
                {[...(style.rules ?? []), ...(style.refinements ?? [])]
                  .filter((x) => !x.startsWith('长期偏好：'))
                  .map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
              </ul>
            </details>
          </>
        ) : (
          <p>{version ? '正在读取项目资料…' : '尚未定稿，首次迭代将建立设计方向。'}</p>
        )}
        {memory && (
          <div>
            <h3>分支记忆</h3>
            <p>{memory}</p>
          </div>
        )}
        <label className="stack">
          长期偏好
          <textarea
            rows={4}
            maxLength={2000}
            placeholder="例如：保留纸张质感；危险状态统一使用朱红。"
            value={notes ?? result?.preferences ?? ''}
            disabled={locked}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>
        <label className="stack">
          下次自动迭代
          <select
            aria-label="设计策略"
            value={mode ?? (result?.locked ? 'keep' : 'auto')}
            disabled={locked}
            onChange={(e) => setMode(e.target.value as typeof mode)}
          >
            <option value="auto">自动 · 沿用定稿，明确换风格时更新</option>
            <option value="keep">锁定 · 大改也沿用当前风格</option>
            <option value="reset">重新定稿 · 保留功能与检查项</option>
          </select>
        </label>
        <small>
          {locked
            ? '当前仅可查看资料。'
            : '锁定和偏好随下一次自动迭代保存到分支，重新定稿只执行一次。临时要求请直接写在消息里。'}
        </small>
        {!locked && (
          <div className="row">
            <button
              className="flat"
              onClick={() => {
                write({ design: undefined, preferences: undefined })
                close()
              }}
            >
              撤销待应用设置
            </button>
            <div className="grow" />
            <button
              className="primary"
              disabled={!!version && !result}
              onClick={() => {
                write({ design: mode, preferences: notes, mode: 'pi' })
                close()
              }}
            >
              应用到下次迭代
            </button>
          </div>
        )}
      </div>
    </Dialog>
  )
}

export function Toolbar({
  created,
  reuse,
  thread,
  manage,
  draft,
  write,
  selected,
  show,
  models,
  prefs,
}: {
  thread: Thread
  manage: Manage
  draft: Draft
  write: WriteDraft
  selected: Job
  created: (job: Job) => void
  reuse: (text: string) => boolean
  show: (id: string) => void
  models: import('./common.js').Model[]
  prefs: import('../../src/desktop/preferences.js').Preferences
}) {
  const [panel, open] = useState<'routes' | 'design' | 'compare' | 'knowledge' | 'desk'>()
  const { book, route, turns } = thread
  const close = () => open(undefined)
  const props = { thread, manage, close }
  const paths = turns.slice(0, turns.indexOf(selected) + 1)
  return (
    <div className="route-tools sheet row">
      <button className="flat" onClick={() => open('routes')} title="切换分支、恢复历史或设为主线">
        <GitBranch />
        <span>{routeName(book, route)}</span>
        {book.routes.length > 1 && <small>· {book.routes.length} 条路线</small>}
      </button>
      {route.undo.length > 0 && (
        <button className="icon" title="恢复旧路线" onClick={() => open('routes')}>
          <Undo2 />
        </button>
      )}
      <div className="grow" />
      {(selected.task.site || selected.originalSite || selected.task.create) && (
        <>
          <button
            className="flat"
            aria-label="项目工作台"
            title="项目概况、任务、知识库与需求变更"
            onClick={() => open('desk')}
          >
            <BookOpen />
            <span>项目工作台{selected.producer ? ' · 制作人' : ''}</span>
          </button>
          <button className="flat" onClick={() => open('design')}>
            <Palette />
            {draft.design === 'reset'
              ? '将重新定稿'
              : draft.design === 'keep'
                ? '已锁定设计'
                : draft.preferences !== undefined
                  ? '偏好待应用'
                  : '项目设计'}
          </button>
          <button
            className="flat"
            onClick={() => open('compare')}
            disabled={
              ![...thread.paths.values()].some((path) => path.some((job) => !active(job) && playable(job)))
            }
          >
            <SplitSquareHorizontal />
            版本对比
          </button>
        </>
      )}
      {panel === 'desk' && (
        <ProjectDesk
          {...props}
          prefs={prefs}
          models={models}
          path={paths}
          locked={active(thread.latest) || selected !== thread.latest}
          show={show}
          created={created}
          reuse={reuse}
          open={open}
        />
      )}
      {panel === 'knowledge' && <Knowledge turns={paths} close={close} />}
      {panel === 'routes' && <Routes {...props} show={show} />}
      {panel === 'design' && (
        <Design
          key={selected.id}
          turns={paths}
          draft={draft}
          write={write}
          locked={prefs.localOnly || active(thread.latest) || selected !== thread.latest}
          close={close}
        />
      )}
      {panel === 'compare' && <VersionCompare {...props} />}
    </div>
  )
}
