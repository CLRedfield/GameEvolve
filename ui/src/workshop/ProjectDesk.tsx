import { useEffect, useState } from 'react'
import { ArrowRight, BookOpen, Check, GitBranch, Play, SplitSquareHorizontal } from 'lucide-react'
import { entriesThrough, latestCards } from '../../../src/studio/journal.js'
import { revisionLabel, type Brief, type RevisionRecord } from '../../../src/studio/changes.js'
import { playable, routeName } from '../../../src/routes.js'
import { api, Dialog, message, type Job } from '../common.js'
import type { Manage, Thread } from '../threads.js'
import { Cards, jobLabel } from './Cards.js'
import { useDeskHead } from './useStudy.js'
import { ProducerPanel } from './ProducerPanel.js'
import { Assets } from './Assets.js'
import { Lab } from './Lab.js'
import { Health } from './Health.js'
import { initialFindings } from '../../../src/studio/health.js'
import './workshop.css'

export type ProjectProps = {
  prefs: import('../../../src/desktop/preferences.js').Preferences
  models: import('../common.js').Model[]
  thread: Thread
  path: Job[]
  manage: Manage
  locked: boolean
  show: (id: string) => void
  created: (next: Job) => void
  reuse: (text: string) => boolean
  close: () => void
  open: (panel: 'routes' | 'knowledge' | 'design' | 'compare') => void
}
const tabs = {
  overview: '项目概况',
  producer: '制作人',
  cards: '任务与问题',
  health: '项目体检',
  lab: '平衡实验',
  assets: '资源工作室',
  design: '制作与变更',
  versions: '版本与分支',
}
type Page = keyof typeof tabs
function Revision({
  job,
  brief,
  locked,
  created,
  close,
}: Pick<ProjectProps, 'locked' | 'created' | 'close'> & { job: Job; brief: Brief }) {
  const [item, choose] = useState('')
  const [after, edit] = useState('')
  const [reason, explain] = useState('')
  const [preview, review] = useState<RevisionRecord>()
  const [busy, work] = useState(false)
  const [error, fail] = useState('')
  const prior = item ? brief.production?.design.items.find((v) => v.id === item)?.acceptance : brief.goal
  async function submit() {
    fail('')
    work(true)
    try {
      if (!preview) {
        review(
          await api.planChange(job.id, {
            kind: item ? 'acceptance' : 'goal',
            ...(item ? { item } : {}),
            after,
            reason,
          }),
        )
      } else {
        const next = await api.applyChange(job.id, preview)
        if (next) {
          close()
          created(next)
        }
      }
    } catch (e) {
      fail(message(e))
      review(undefined)
    } finally {
      work(false)
    }
  }
  return (
    <div className="card-edit">
      <label>
        要调整的要求
        <select
          disabled={locked || busy}
          value={item}
          onChange={(e) => {
            choose(e.target.value)
            review(undefined)
            edit('')
          }}
        >
          <option value="">项目目标</option>
          {brief.production?.design.items.map((v) => (
            <option key={v.id} value={v.id}>
              {v.title} · 验收条件
            </option>
          ))}
        </select>
      </label>
      <div className="desk-before">
        <small>原要求</small>
        <p>{prior}</p>
      </div>
      {locked ? (
        <small>当前只读。请在分支末尾的可玩版本上发起变更。</small>
      ) : (
        <>
          <label>
            新要求
            <textarea
              maxLength={700}
              rows={3}
              value={after}
              disabled={busy}
              onChange={(e) => {
                edit(e.target.value)
                review(undefined)
              }}
            />
          </label>
          <label>
            变更原因
            <input
              maxLength={480}
              value={reason}
              disabled={busy}
              onChange={(e) => {
                explain(e.target.value)
                review(undefined)
              }}
            />
          </label>
          {preview && (
            <div className="study-message">
              <strong>变更影响 · {preview.label}</strong>
              <p>
                {preview.recheck.length
                  ? '需重新验收：' + preview.recheck.join('、')
                  : '原有验收路线和检查保持不变。'}
              </p>
              <small>新分支只复测现有功能。通过该复测不代表新要求已经实现。</small>
            </div>
          )}
          <div className="row wrap">
            <small>保留旧分支 · 不写回 · 不调用模型</small>
            <span className="spacer" />
            <button
              className="primary"
              disabled={!after.trim() || !reason.trim() || after.trim() === prior || busy}
              onClick={submit}
            >
              <GitBranch />
              {preview ? '确认并开分支' : '查看变更影响'}
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="study-warning" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
export function ProjectDesk(props: ProjectProps) {
  const { thread, path, locked, manage, show, reuse, close, open } = props
  const [page, tab] = useState<Page>(path.at(-1)?.producer ? 'producer' : 'overview')
  const top = useDeskHead(page)
  const [item, focusCard] = useState<string>()
  function openCards(id?: string) {
    focusCard(id)
    tab('cards')
  }
  const [brief, read] = useState<Brief>()
  const [error, fail] = useState('')
  const { book, route } = thread
  const selected = path.at(-1)!
  const versions = path.filter((j) => playable(j) && !!j.checkpoint).reverse()
  const job = versions[0]
  const log = entriesThrough(route.journal, path)
  const hints = job ? initialFindings(job, brief) : []
  const context = job
    ? { ...props, job, log, locked: locked || job !== selected, viewCards: openCards }
    : undefined
  const cards = latestCards(log)
  const prompt = (job?.inspection?.findings ?? hints).find(
    (v) => !cards.some((c) => c.card.origin === 'health:' + job?.id + ':' + v.key),
  )
  const unfinished = cards.filter((e) => e.card.state === 'open' || e.card.state === 'making')
  const production = brief?.production ?? selected.workflow?.production
  const design = production?.design
  const project = selected.originalSite
  const related = [...thread.index.values()].filter(
    (j) => project && j.originalSite === project && j.threadId !== thread.id && playable(j),
  )
  const revisions = path.filter((j) => !!j.revision).reverse()
  const jump = (id: string) => {
    close()
    show(id)
  }
  useEffect(() => {
    let active = true
    if (job)
      api
        .brief(job.id)
        .then((next) => {
          if (active) read(next)
        })
        .catch((e) => {
          if (active) fail(message(e))
        })
    return () => {
      active = false
    }
  }, [job?.id])
  const version = (v: Job) => (
    <div className="desk-line" key={v.id}>
      <button className="desk-title" onClick={() => jump(v.id)}>
        <small>
          {book.marks[v.id] || jobLabel(v)} · {v.status === 'passed' ? '复测通过' : '有保存点'}
        </small>
        <strong>
          {v.revision ? '需求变更：' + v.revision.label : v.outcome?.slice(0, 180) || '已保留的版本'}
        </strong>
        {!!v.tours?.length && (
          <small>
            {v.tours.length} 份演示 · {v.tours.filter((t) => t.result === 'passed').length} 份双测通过
          </small>
        )}
      </button>
      <button
        className="subtle"
        disabled={locked && v.status === 'running'}
        onClick={() => api.preview(v.id).catch((e) => fail(message(e)))}
      >
        <Play />
        试玩
      </button>
      <button className="icon" aria-label="回到版本" onClick={() => jump(v.id)}>
        <ArrowRight />
      </button>
    </div>
  )
  return (
    <Dialog title="项目工作台" close={close}>
      <div className="workshop" ref={top}>
        <div className="row wrap desk-heading">
          <strong>{design?.title ?? brief?.name ?? thread.title}</strong>
          <span className="spacer" />
          <button className="flat" onClick={() => open('routes')}>
            <GitBranch />
            {routeName(book, route)} · 切换分支
          </button>
        </div>
        <nav className="row desk-tabs" aria-label="工作台视图">
          {(Object.keys(tabs) as Page[]).map((p) => (
            <button key={p} aria-pressed={p === page} onClick={() => (p === 'cards' ? openCards() : tab(p))}>
              {tabs[p]}
            </button>
          ))}
        </nav>
        {locked && page !== 'producer' && (
          <small>只读视图 · 已展示到所选版本。要记录新进展，请切回当前分支末尾。</small>
        )}
        {page === 'producer' && (
          <ProducerPanel
            health={() => tab('health')}
            key={selected.id}
            {...props}
            selected={selected}
            brief={brief}
            tasks={unfinished}
          />
        )}
        {page === 'overview' && (
          <>
            <div className="desk-intro">
              <small>当前目标</small>
              <h3>{brief?.goal ?? design?.vision ?? selected.task.goal ?? thread.title}</h3>
              {design && <p>{design.loop}</p>}
            </div>
            <div className="desk-metrics">
              <button onClick={() => openCards()}>
                <strong>{unfinished.length}</strong>待处理
              </button>
              <button onClick={() => tab('design')}>
                <strong>
                  {production
                    ? production.proofs.length + ' / ' + production.design.stages.length
                    : (brief?.routes.length ?? '—')}
                </strong>
                {production ? '已验收阶段' : '回归路线'}
              </button>
              <button onClick={() => tab('health')} disabled={!job}>
                <strong>{job?.inspection?.total ?? (hints.length || '—')}</strong>
                {job?.inspection ? '体检发现' : '体检线索'}
              </button>
              <button onClick={() => tab('versions')}>
                <strong>{versions.length}</strong>保留版本
              </button>
            </div>
            {prompt && (
              <button className="desk-line" onClick={() => tab('health')}>
                <strong>
                  {job?.inspection ? '体检发现' : '体检线索'} · {prompt.title}
                </strong>
                <span className="spacer" />
                <ArrowRight />
              </button>
            )}
            {job?.revision && (
              <div className="study-message">
                <strong>新要求仍需实现和核实</strong>
                <p>{revisionLabel(job.revision)}</p>
                <button
                  className="subtle"
                  disabled={locked}
                  onClick={() => {
                    if (reuse(revisionLabel(job.revision!) + '。请继续制作并复测。')) close()
                    else fail('草稿空间不足。')
                  }}
                >
                  写入制作草稿
                  <ArrowRight />
                </button>
              </div>
            )}
            {unfinished.slice(0, 3).map((e) => (
              <button key={e.id} className="desk-line" onClick={() => openCards(e.id)}>
                <strong>{e.card.title}</strong>
                <span className="spacer" />
                <ArrowRight />
              </button>
            ))}
            <div className="row wrap">
              <strong>最近的可玩版本</strong>
              <span className="spacer" />
              <button className="flat" onClick={() => open('knowledge')}>
                <BookOpen />
                知识库
              </button>
              <button className="flat" onClick={() => open('design')}>
                风格和偏好
              </button>
            </div>
            {job ? version(job) : <small>还没有实测保存点。可以先在任务与问题中整理目标。</small>}
          </>
        )}
        {page === 'cards' && (
          <Cards key={item} {...{ thread, path, log, manage, show, reuse, close, locked, item }} />
        )}
        {page === 'health' &&
          (context ? (
            <Health key={context.job.id} context={context} initial={hints} />
          ) : (
            <small>需要一个已归档的 Web 保留版。</small>
          ))}
        {page === 'lab' &&
          (context ? (
            <Lab key={context.job.id} context={context} />
          ) : (
            <small>需要一个已归档的 Web 保留版。</small>
          ))}
        {page === 'assets' &&
          (context ? (
            <Assets key={context.job.id} context={context} created={props.created} />
          ) : (
            <small>需要一个已归档的 Web 保留版。</small>
          ))}
        {page === 'design' && (
          <>
            {design && (
              <section>
                <h3>
                  {design.title} · 第 {production!.revision} 版策划
                </h3>
                <p>{design.vision}</p>
                <p>
                  {design.controls} · {design.progression}
                </p>
                {design.stages.map((s) => {
                  const proof = production!.proofs.find((p) => p.stage === s.id)
                  return (
                    <details className="desk-detail" key={s.id}>
                      <summary>
                        {proof ? '已验收' : '待验收'} · {s.title}
                      </summary>
                      <p>{s.approach}</p>
                      {design.items
                        .filter((item) => s.items.includes(item.id))
                        .map((item) => (
                          <p key={item.id}>
                            <strong>
                              {item.title} × {item.quantity}
                            </strong>{' '}
                            · {item.acceptance}
                          </p>
                        ))}
                      {proof && (
                        <small>
                          已实测 {proof.readings.length} 个读数 · {proof.challenges?.length ?? 0} 项独立挑战
                        </small>
                      )}
                    </details>
                  )
                })}
              </section>
            )}
            {brief && job && (
              <>
                <details className="desk-detail">
                  <summary>保留的回归路线 · {brief.routes.length}</summary>
                  {brief.routes.map((r) => (
                    <p key={r.name}>
                      {r.name} · {r.steps} 步 · {r.checks} 项状态或文字断言
                    </p>
                  ))}
                </details>
                <strong>变更要求</strong>
                <Revision {...props} job={job} brief={brief} locked={locked || selected !== job} />
              </>
            )}
            {!brief && !design && <p>暂无可读取的制作档案。</p>}
            {revisions.map((j) => (
              <details key={j.id} className="desk-detail">
                <summary>
                  {jobLabel(j)} · {j.checkpoint ? '已建分支' : '尝试记录'}
                </summary>
                <p>原要求：{j.revision!.before}</p>
                <p>{revisionLabel(j.revision!)}</p>
                <button className="subtle" onClick={() => jump(j.revision!.source)}>
                  查看原版本
                </button>
              </details>
            ))}
          </>
        )}
        {page === 'versions' && (
          <>
            <div className="row wrap">
              <strong>当前分支 · {versions.length} 个保存点</strong>
              <span className="spacer" />
              <button className="subtle" disabled={!versions.length} onClick={() => open('compare')}>
                <SplitSquareHorizontal />
                版本对比
              </button>
            </div>
            {versions.map(version)}
            {book.routes
              .filter((r) => r.id !== route.id)
              .map((r) => (
                <button
                  key={r.id}
                  className="desk-line"
                  disabled={locked}
                  onClick={async () => {
                    try {
                      await manage({ kind: 'switch', id: r.id })
                      close()
                    } catch (e) {
                      fail(message(e))
                    }
                  }}
                >
                  <GitBranch />
                  切换到 {routeName(book, r)}
                  <span className="spacer" />
                  <ArrowRight />
                </button>
              ))}
            {!!related.length && (
              <details className="desk-detail">
                <summary>同一工程的其他会话 · {related.length} 个版本</summary>
                {related.map(version)}
              </details>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="study-warning">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  )
}
