import { useState } from 'react'
import { Activity, ArrowRight, Check } from 'lucide-react'
import { describeFinding, severityLabel, type Finding } from '../../../src/studio/health.js'
import { latestCards, stateLabels } from '../../../src/studio/journal.js'
import { api, message, type Job } from '../common.js'
import { jobLabel, type Context } from './Cards.js'
import { useStudy } from './useStudy.js'

export type StudyProps = Context & { job: Job; viewCards: (id: string) => void }
function Disposition({ item, context }: { item: Finding; context: StudyProps }) {
  const {
    job,
    locked,
    manage,
    thread: { route },
    log,
    viewCards,
  } = context
  const [intent, keep] = useState(false)
  const [reason, explain] = useState('')
  const [error, fail] = useState('')
  const [busy, work] = useState(false)
  const origin = 'health:' + job.id + ':' + item.key
  const existing = latestCards(log).find((e) => e.card.origin === origin)
  if (existing)
    return (
      <div className="row wrap">
        <button className="flat" onClick={() => viewCards(existing.id)}>
          <Check />
          {stateLabels[existing.card.state]} · 查看记录
          <ArrowRight />
        </button>
        <small>{existing.reason}</small>
      </div>
    )
  if (locked) return null
  async function create() {
    work(true)
    try {
      await manage({
        kind: 'card',
        route: route.id,
        tip: route.tip,
        revision: route.journal?.length ?? 0,
        card: {
          origin,
          kind: intent ? 'decision' : item.severity === 'failure' ? 'issue' : 'task',
          state: intent ? 'intentional' : 'open',
          priority: item.severity === 'failure' ? 'high' : 'normal',
          title: item.title,
          detail: describeFinding(item),
        },
        reason: intent ? reason.trim() : '',
      })
    } catch (e) {
      fail(message(e))
    } finally {
      work(false)
    }
  }
  return (
    <>
      {intent && (
        <label>
          保留依据
          <input
            autoFocus
            value={reason}
            maxLength={500}
            onChange={(e) => explain(e.target.value)}
            placeholder="例如：练习模式没有失败条件"
          />
        </label>
      )}
      <div className="row wrap">
        <button className="subtle" disabled={busy || (intent && !reason.trim())} onClick={create}>
          {intent ? '确认有意保留' : item.severity === 'failure' ? '登记问题' : '转为改进任务'}
        </button>
        <button className="flat" disabled={busy} onClick={() => keep(!intent)}>
          {intent ? '取消' : '这是有意设计'}
        </button>
      </div>
      {error && (
        <p role="alert" className="study-warning">
          {error}
        </p>
      )}
    </>
  )
}

function FindingRow({ item, context }: { item: Finding; context: StudyProps }) {
  return (
    <section className="finding">
      <div className="row wrap">
        <span className={'signal ' + item.severity}>{severityLabel[item.severity]}</span>
        <strong>{item.title}</strong>
        {item.route && (
          <small>
            {item.route}
            {item.step && ' / ' + item.step}
          </small>
        )}
      </div>
      <dl>
        <dt>证据</dt>
        <dd>{item.fact}</dd>
        <dt>可能原因</dt>
        <dd>{item.hypothesis}</dd>
        <dt>建议</dt>
        <dd>{item.suggestion}</dd>
      </dl>
      <Disposition {...{ item, context }} />
    </section>
  )
}

export function Health({ context, initial }: { context: StudyProps; initial: Finding[] }) {
  const { job } = context
  const { busy, error, elapsed, run, stop } = useStudy(job.id)
  const [fresh, update] = useState(job.inspection)
  const report = fresh ?? job.inspection
  const [severity, filter] = useState('')
  const findings = report?.findings ?? initial
  const visible = findings.filter((f) => !severity || f.severity === severity)
  const check = () =>
    run(
      () => api.inspect(job.id),
      (current) => {
        update(current)
        filter('')
      },
    )
  return (
    <>
      <div className="row wrap">
        <div>
          <strong>项目体检</strong>
          <p>
            <small>{jobLabel(job)}</small>
          </p>
        </div>
        <span className="spacer" />
        {busy ? (
          <button className="subtle" onClick={stop}>
            停止体检 · {elapsed} 秒
          </button>
        ) : (
          <button className="primary" onClick={check}>
            <Activity />
            {report ? '重新体检' : '开始体检'}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="study-warning">
          {error}
        </p>
      )}
      <div className="study-message" role="status">
        {busy
          ? '正在回放全部路线两次，离开此页会停止。下方保留上次完整结果。'
          : 'Web 保留版 · 在隔离副本上从头回放两遍。不调用模型，不改游戏文件。'}
        {!report && <p>当前仅依据已归档的报告和配置提示线索，尚未重新实测。</p>}
      </div>
      {report && (
        <>
          <div className="row wrap">
            <strong>
              本地复测 · {report.routes.filter((r) => r.passed).length} / {report.routes.length} 条路线通过
            </strong>
            <span className="spacer" />
            <small>
              {new Date(report.time).toLocaleString('zh-CN')} · {report.digest.slice(0, 10)}
            </small>
          </div>
          <div className="study-table">
            <table>
              <thead>
                <tr>
                  <th>路线</th>
                  <th>双测</th>
                  <th>有读数 / 步</th>
                  <th>断言</th>
                  <th>首轮结局</th>
                  <th>P95</th>
                </tr>
              </thead>
              <tbody>
                {report.routes.map((r, i) => (
                  <tr key={i}>
                    <th>
                      {r.id}
                      <br />
                      <small>
                        {r.width} × {r.height}
                      </small>
                    </th>
                    <td>{!r.complete ? '中断' : !r.stable ? '不一致' : r.passed ? '通过' : '未通过'}</td>
                    <td>
                      {r.observed} / {r.steps}
                    </td>
                    <td>{r.assertions}</td>
                    <td>{r.wins && r.losses ? '胜 / 负' : r.wins ? '胜' : r.losses ? '负' : '未识别'}</td>
                    <td>{r.p95 === undefined ? '—' : r.p95.toFixed(1) + ' ms'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <small>{report.boundaries.join(' ')}</small>
        </>
      )}
      <div className="row wrap">
        <strong>
          {report ? '本次发现' : '已有线索'} · {visible.length}
        </strong>
        <span className="spacer" />
        {findings.length > 0 && (
          <label>
            <select aria-label="筛选诊断" value={severity} onChange={(e) => filter(e.target.value)}>
              <option value="">全部类型</option>
              {Object.entries(severityLabel).map(([key, label]) => (
                <option key={key} value={key}>
                  {label} · {findings.filter((f) => f.severity === key).length}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {report && report.total > findings.length && (
        <small>
          共 {report.total} 条，优先显示 {findings.length} 条。
        </small>
      )}
      {!visible.length && (
        <p>
          {severity
            ? '没有这一类发现。'
            : report
              ? '本次范围内未发现额外问题。'
              : '已有记录未提示明显问题。体检可检查开局复现、输入反馈与重开覆盖。'}
        </p>
      )}
      {visible.map((f) => (
        <FindingRow key={f.key} item={f} context={context} />
      ))}
      {report && initial.some((f) => f.key === 'tours') && (
        <small>手动演示未纳入本次体检。仍有演示待复核，请在“演示与回归”里查看。</small>
      )}
    </>
  )
}
