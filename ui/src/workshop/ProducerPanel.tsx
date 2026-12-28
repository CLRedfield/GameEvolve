import type { PatchPreview } from '../../../src/core/changes.js'
import { FileList } from '../Changes.js'
import { useState } from 'react'
import { ArrowRight, Check, CirclePause, Download, FileCheck2, Play, RotateCcw } from 'lucide-react'
import {
  phaseLabels,
  stageAt,
  stageLabels,
  targetText,
  remainingTime,
  stageLimit,
  type ProducerAction,
  type Episode,
} from '../../../src/studio/producer.js'
import type { Brief } from '../../../src/studio/changes.js'
import type { Entry } from '../../../src/studio/journal.js'
import { active, api, message, type Job } from '../common.js'
import type { ProjectProps } from './ProjectDesk.js'
import { ProducerForm } from './ProducerForm.js'
import { useDeskHead } from './useStudy.js'
import './producer.css'

type Props = ProjectProps & { health: () => void; selected: Job; tasks: Entry[]; brief?: Brief }
const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1000)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
const status = (e: Episode) => (e.phase === 'running' && e.pause ? '本阶段后暂停' : phaseLabels[e.phase])
export function ProducerStatus({ job }: { job: Job }) {
  const e = job.producer!
  const step = stageAt(e.plan, e.index)
  return (
    <div className="producer-strip" data-state={e.phase}>
      <div className="row wrap">
        <strong>
          制作人 · {e.index + 1} / {e.plan.steps.length + 1}
        </strong>
        <span>{status(e)}</span>
        <span className="spacer" />
        <small>
          {e.calls} / {e.plan.maxCalls} 次调用 · {clock(e.spentMs)} / {e.plan.minutes} 分钟
        </small>
      </div>
      <div>{step.instruction}</div>
      {e.reason && <p>{e.reason}</p>}
      {!['accepted', 'retried', 'cancelled'].includes(e.phase) && (
        <small>
          项目工作台 → 制作人 ·{' '}
          {e.phase === 'running'
            ? '查看进度与暂停'
            : e.phase === 'delivered'
              ? '查看验收与导出'
              : '核对证据与下一步'}
        </small>
      )}
    </div>
  )
}
export function ProducerPanel(props: Props) {
  const { thread, selected: job, brief, locked, close, show, created, path } = props
  const e = job.producer
  const [fresh, create] = useState(false)
  const [diff, compare] = useState<PatchPreview>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [note, write] = useState('')
  const [destination, exported] = useState('')
  const head = useDeskHead(fresh ? 'new' : (e?.phase ?? 'form'))
  const canStart = !locked && !!job.checkpoint && ['passed', 'partial'].includes(job.status)
  if (!e || fresh)
    return (
      <div ref={head}>
        {!canStart ? (
          <small>请在当前分支末尾选择已完成复测的 Web 版本。早期保存点可以先开分支。</small>
        ) : brief ? (
          <ProducerForm {...props} job={job} brief={brief} cancel={fresh ? () => create(false) : undefined} />
        ) : (
          <small>正在读取回归路线…</small>
        )}
      </div>
    )
  const { plan, phase, proof } = e
  const owner =
    thread.route.id === e.run &&
    job === thread.latest &&
    [...thread.index.values()].find((j) => j.producer?.run === e.run)?.id === job.id
  const stage = stageAt(plan, e.index)
  const review = phase === 'review'
  const deliver = stage.kind === 'delivery'
  const retry = ['review', 'blocked', 'hold'].includes(phase)
  const timeLeft = remainingTime(e) > 0
  const enough = timeLeft && (stage.kind !== 'improve' || stageLimit(e) > 0)
  const records = path.filter((j) => j.producer?.run === e.run)
  const jump = (id: string) => {
    close()
    show(id)
  }
  async function run(task: () => Promise<unknown>) {
    if (busy) return
    wait(true)
    fail('')
    try {
      await task()
    } catch (err) {
      fail(message(err))
    } finally {
      wait(false)
    }
  }
  const act = (action: ProducerAction) =>
    run(async () => {
      const next = await api.productionAction(job.id, action)
      if (next && next.id !== job.id) {
        close()
        created(next)
      }
      if (next) write('')
    })
  return (
    <div className="producer-panel" ref={head}>
      <div className="producer-header">
        <div className="row wrap">
          <strong>
            {status(e)} · {e.index + 1} / {plan.steps.length + 1}
          </strong>
          <small>{plan.model || '全程本地'} · 独立分支</small>
        </div>
        <h3>{plan.goal}</h3>
        <div className="producer-rail">
          {Array.from({ length: plan.steps.length + 1 }, (_, i) => (
            <span
              key={i}
              data-progress={
                i < e.index || phase === 'delivered' ? 'done' : i === e.index ? 'current' : 'waiting'
              }
            />
          ))}
        </div>
        <div className="row wrap">
          <span>
            累计 {clock(e.spentMs)} / {plan.minutes} 分钟
          </span>
          <span>
            模型 {e.calls} / {plan.maxCalls} 次
          </span>
          {phase === 'running' && <small>每 15 秒更新</small>}
        </div>
      </div>
      <section className="producer-spec">
        <div className="row wrap">
          <strong>{stageLabels[stage.kind]}</strong>
          <span>{stage.instruction}</span>
        </div>
        {plan.bothOutcomes && <small>交付须稳定复现胜利和失败</small>}
        {plan.target && <div>交付目标 · {targetText(plan.target)}</div>}
        <small>至少 {plan.minChecks} 条状态与文案断言 · 机器只检查可测结果，体验与目标由你确认。</small>
        {e.reason && <div className="producer-error">{e.reason}</div>}
        {proof && (
          <>
            <div className="producer-stats">
              <span>
                <b>{proof.scenes}</b>条路线
              </span>
              <span>
                <b>{proof.steps}</b>步回放
              </span>
              <span>
                <b>{proof.checks}</b>条断言
              </span>
              <span>
                <b>{proof.netFiles ?? proof.files}</b>
                {proof.netFiles !== undefined ? '个文件净变化' : '个文件改变'}
              </span>
            </div>
            {job.inspection?.digest === proof.digest && (
              <div className="row wrap">
                <small>
                  项目体检 · {job.inspection.routes.filter((s) => s.passed && s.wins).length} 条胜利路线 /{' '}
                  {job.inspection.routes.filter((s) => s.passed && s.losses).length} 条失败路线
                </small>
                <span className="spacer" />
                <button className="flat" onClick={props.health}>
                  查看 {job.inspection.total} 条体检提示
                  <ArrowRight />
                </button>
              </div>
            )}
            {proof.repeats === 2 && (
              <strong className="row">
                <FileCheck2 />
                已从封存副本独立复测两次
                {proof.observation !== undefined ? ' · 实测 ' + proof.observation : ''}
              </strong>
            )}
            {!!(proof.netFiles ?? proof.files) && (
              <div>
                <button
                  className="subtle"
                  aria-expanded={!!diff}
                  disabled={busy}
                  onClick={() =>
                    diff ? compare(undefined) : void run(async () => compare(await api.stageDiff(job.id)))
                  }
                >
                  {diff ? '收起文件差异' : deliver ? '核对全计划净变化' : '核对本阶段改动'}
                </button>
                {diff && <FileList id={job.id} stats={diff} enabled ready={diff} />}
              </div>
            )}
            <div className="row wrap">
              <small title={proof.digest}>保存点 {proof.digest.slice(0, 12)}</small>
              <span className="spacer" />
              <button className="subtle" disabled={busy} onClick={() => void run(() => api.preview(job.id))}>
                <Play />
                试玩保存点
              </button>
              <button className="flat" onClick={() => void run(() => api.reveal(job.id, 'report'))}>
                查看报告
                <ArrowRight />
              </button>
            </div>
          </>
        )}
        {e.note && <div>验收记录 · {e.note}</div>}
        {!owner && <small>这是历史阶段。请切回原制作分支的最新阶段继续。</small>}
        {owner && active(job) && (
          <div className="row wrap">
            {!deliver && !stage.review && (
              <button
                className="subtle"
                disabled={busy || job.status !== 'running'}
                onClick={() => void act({ kind: e.pause ? 'unhold' : 'hold' })}
              >
                <CirclePause />
                {e.pause ? '取消阶段后暂停' : '本阶段后暂停'}
              </button>
            )}
            {stage.review && <small>本阶段结束后等待人工验收。</small>}
            <button
              className="flat"
              disabled={busy || job.status !== 'running'}
              onClick={() => void run(() => api.stop(job.id))}
            >
              立即停止
            </button>
          </div>
        )}
        {owner && retry && (
          <>
            <label>
              {review ? '验收或重做说明' : '重做说明'}
              <textarea
                maxLength={500}
                rows={2}
                value={note}
                onChange={(ev) => write(ev.target.value)}
                placeholder={
                  review ? '哪些证据满足目标？还需要改什么？' : '重做将从本阶段原输入开始，保留消耗记录。'
                }
              />
            </label>
            {!enough && <small>本阶段剩余额度不足，无法重做。可以从有效保存点另开计划。</small>}
            <div className="row wrap">
              {review && (
                <button
                  className="primary"
                  disabled={busy || !note.trim()}
                  onClick={() => void act({ kind: 'approve', note })}
                >
                  <Check />
                  {deliver ? '确认验收' : '通过并继续'}
                </button>
              )}
              {phase === 'hold' && (
                <button
                  className="primary"
                  disabled={busy || !timeLeft}
                  onClick={() => void act({ kind: 'resume' })}
                >
                  <Play />
                  继续下一阶段
                </button>
              )}
              <button
                className="subtle"
                disabled={busy || !note.trim() || !enough}
                onClick={() => void act({ kind: 'retry', note })}
              >
                <RotateCcw />
                从原输入重做
              </button>
              <span className="spacer" />
              <button className="flat" disabled={busy} onClick={() => void act({ kind: 'cancel' })}>
                终止计划
              </button>
            </div>
          </>
        )}
        {phase === 'delivered' && (
          <>
            <div className="row wrap">
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    exported((await api.exportProject(job.id)) ?? '')
                  })
                }
              >
                <Download />
                导出验收版
              </button>
              <small>逐文件核验副本，验收记录不随游戏导出。</small>
            </div>
            {destination && <small>已导出至 {destination}</small>}
          </>
        )}
        {error && (
          <div className="producer-error" role="alert">
            {error}
          </div>
        )}
      </section>
      <div className="row wrap">
        <strong>阶段与证据</strong>
        <span className="spacer" />
        <small>重做不会退回额度</small>
      </div>
      <div>
        {Array.from({ length: plan.steps.length + 1 }, (_, i) => {
          const phase = stageAt(plan, i)
          const history = records.filter((v) => v.producer!.index === i)
          return (
            <div key={i} className="producer-history">
              <strong>
                {i + 1} · {phase.instruction}
              </strong>
              <small>
                {stageLabels[phase.kind]}
                {phase.rounds ? ' · ' + phase.rounds + ' 轮' : ''} ·{' '}
                {phase.review ? '人工验收' : '通过后继续'}
              </small>
              {history.map((job) => {
                const step = job.producer!
                return (
                  <button key={job.id} className="flat" onClick={() => jump(job.id)}>
                    <span>
                      {status(step)} · {job.usage?.calls ?? 0} 次调用
                      {step.proof ? ' · ' + step.proof.digest.slice(0, 10) : ''}
                      {step.note && <small>{step.note}</small>}
                    </span>
                    <ArrowRight />
                  </button>
                )
              })}
            </div>
          )
        })}
      </div>
      {canStart && (
        <button className="subtle" disabled={busy} onClick={() => create(true)}>
          从此保存点另开计划
        </button>
      )}
    </div>
  )
}
