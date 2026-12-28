import { useState } from 'react'
import { Plus, ArrowRight, History, CircleCheck } from 'lucide-react'
import {
  cardPrompt,
  stateLabels,
  kindLabels,
  priorityLabels,
  latestCards,
  type Card,
  type Entry,
  type CardAction,
} from '../../../src/studio/journal.js'
import type { Job } from '../common.js'
import { message, title } from '../common.js'
import type { Thread, Manage } from '../threads.js'
import { playable } from '../../../src/routes.js'

export type StudyProps = Context & { job: Job; viewCards: (id: string) => void }
export type Context = {
  thread: Thread
  path: Job[]
  log: Entry[]
  manage: Manage
  show: (id: string) => void
  reuse: (text: string) => boolean
  close: () => void
  locked: boolean
  item?: string
}
const empty: Card = { title: '', detail: '', priority: 'normal', state: 'open', kind: 'task' }
export const jobLabel = (j: Job) =>
  new Date(j.started).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }) +
  ' · ' +
  title(j).slice(0, 45)

export function Cards({ thread, path, log, manage, show, reuse, close, locked, item }: Context) {
  const list = latestCards(log)
  const [subset, filter] = useState('active')
  const start = list.find((e) => e.id === item)
  const [selected, select] = useState<Entry | undefined>(start)
  const [form, edit] = useState<Card | undefined>(start?.card)
  const [proof, link] = useState(start?.proof ?? '')
  const [reason, note] = useState('')
  const [busy, work] = useState(false)
  const [error, fail] = useState('')
  const versions = path.filter((v) => playable(v) && v.status === 'passed' && v.checkpoint)
  const shown = list.filter(
    ({ card: c }) =>
      subset === 'all' || (subset === 'active' ? ['open', 'making'].includes(c.state) : c.kind === subset),
  )
  const history = log.filter((e) => e.id === selected?.id).reverse()
  const begin = (entry?: Entry) => {
    select(entry)
    edit(entry?.card ?? empty)
    note('')
    link(entry?.proof ?? '')
    fail('')
  }
  const save = async () => {
    if (!form || locked || busy) return
    work(true)
    fail('')
    const action: CardAction = {
      kind: 'card',
      route: thread.route.id,
      tip: thread.route.tip,
      revision: thread.route.journal?.length ?? 0,
      item: selected?.id,
      card: form,
      reason,
      proof: proof || undefined,
    }
    try {
      await manage(action)
      edit(undefined)
      filter('all')
    } catch (e) {
      fail(message(e))
    } finally {
      work(false)
    }
  }
  return (
    <>
      {form ? (
        <div className="card-edit">
          <div className="row wrap">
            <strong>{selected ? '处理记录' : '添加到当前分支'}</strong>
            <span className="spacer" />
            <button className="subtle" onClick={() => edit(undefined)}>
              返回列表
            </button>
          </div>
          <div className="fields">
            <label>
              类型
              <select
                disabled={!!selected || locked}
                value={form.kind}
                onChange={(e) => edit({ ...form, kind: e.target.value as Card['kind'] })}
              >
                {Object.entries(kindLabels).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              优先级
              <select
                disabled={locked}
                value={form.priority}
                onChange={(e) => edit({ ...form, priority: e.target.value as Card['priority'] })}
              >
                {Object.entries(priorityLabels).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            标题
            <input
              readOnly={locked}
              maxLength={100}
              value={form.title}
              onChange={(e) => edit({ ...form, title: e.target.value })}
            />
          </label>
          <label>
            说明与验收条件
            <textarea
              rows={3}
              readOnly={locked}
              maxLength={1000}
              value={form.detail}
              onChange={(e) => edit({ ...form, detail: e.target.value })}
            />
          </label>
          <div className="fields">
            <label>
              处理状态
              <select
                disabled={locked}
                value={form.state}
                onChange={(e) => edit({ ...form, state: e.target.value as Card['state'] })}
              >
                {Object.entries(stateLabels).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              复测依据
              <select disabled={locked} value={proof} onChange={(e) => link(e.target.value)}>
                <option value="">未关联版本</option>
                {versions
                  .slice()
                  .reverse()
                  .map((v) => (
                    <option key={v.id} value={v.id}>
                      {jobLabel(v)}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          {!locked && (
            <>
              <label>
                处理说明
                <input
                  maxLength={500}
                  value={reason}
                  onChange={(e) => note(e.target.value)}
                  placeholder="已核实、暂缓或有意保留时必填"
                />
              </label>
              <div className="row">
                <small>已核实由你确认，关联版本不自动证明这项需求已满足。</small>
                <span className="spacer" />
                <button
                  className="primary"
                  disabled={
                    busy ||
                    !form.title.trim() ||
                    (!proof && form.state === 'verified') ||
                    (!reason.trim() && ['intentional', 'verified', 'parked'].includes(form.state))
                  }
                  onClick={save}
                >
                  <CircleCheck />
                  保存记录
                </button>
              </div>
            </>
          )}
          {!!history.length && (
            <details>
              <summary>
                <History /> 变更历史 · {history.length}
              </summary>
              {history.map((e, i) => (
                <section key={i} className="desk-line">
                  <div>
                    <strong>
                      {stateLabels[e.card.state]} · {e.card.title}
                    </strong>
                    <p>{e.card.detail}</p>
                    <small>
                      {new Date(e.time).toLocaleString()} · {e.reason || '创建或更新'}
                    </small>
                  </div>
                  <button
                    className="subtle"
                    onClick={() => {
                      close()
                      show(e.proof ?? e.at)
                    }}
                  >
                    {e.proof ? '查看依据' : '回到当时版本'}
                  </button>
                </section>
              ))}
            </details>
          )}
        </div>
      ) : (
        <>
          <div className="row wrap workshop-top">
            <select aria-label="筛选记录" value={subset} onChange={(e) => filter(e.target.value)}>
              <option value="active">未完成</option>
              <option value="all">全部记录</option>
              {Object.entries(kindLabels).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <span className="spacer" />
            <button className="primary" disabled={locked} onClick={() => begin()}>
              <Plus />
              添加记录
            </button>
          </div>
          {!shown.length && (
            <p className="desk-empty">
              这里还没有符合条件的记录。把要做的事、试玩问题或设计决定留在这个分支。
            </p>
          )}
          {shown.map((e) => (
            <div className="desk-line" key={e.id}>
              <button onClick={() => begin(e)} className="desk-title">
                <small>
                  {kindLabels[e.card.kind]} · {priorityLabels[e.card.priority]} · {stateLabels[e.card.state]}
                </small>
                <strong>{e.card.title}</strong>
                <span>{e.card.detail}</span>
              </button>
              <button
                className="subtle"
                disabled={locked}
                onClick={() => {
                  if (reuse(cardPrompt(e.card))) close()
                  else fail('草稿空间不足，未写入。')
                }}
              >
                写入草稿
                <ArrowRight />
              </button>
            </div>
          ))}
        </>
      )}
      {error && (
        <p className="study-warning" role="alert">
          {error}
        </p>
      )}
    </>
  )
}
