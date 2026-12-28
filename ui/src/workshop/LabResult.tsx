import { useState } from 'react'
import { ArrowRight, Copy } from 'lucide-react'
import {
  conclusion,
  labNote,
  letter,
  metricTitle,
  numberText,
  outcomeText,
  splitLabel,
  summary,
  type Experiment,
  type Split,
} from '../../../src/studio/balance.js'
import { api, message } from '../common.js'
import type { StudyProps } from './Cards.js'

function Statistics({ report, split }: { report: Experiment; split: Split }) {
  return (
    <div className="study-table">
      <table aria-label={splitLabel[split]}>
        <thead>
          <tr>
            <th>{splitLabel[split]}</th>
            <th>有效 / 局</th>
            <th>胜 / 负</th>
            <th>{report.plan.metric === 'win' ? '胜率 %' : '均值'}</th>
            <th>范围</th>
            <th>A 优势</th>
            <th>A 优 / 平 / 劣</th>
          </tr>
        </thead>
        <tbody>
          {report.strategies.map((s, i) => {
            const v = summary(report, split, i)
            return (
              <tr key={i}>
                <th>
                  {letter(i)} · {s.label}
                </th>
                <td>
                  {v.valid} / {v.count}
                </td>
                <td>
                  {v.wins} / {v.losses}
                </td>
                <td>{numberText(v.mean)}</td>
                <td>{v.range?.map((n) => numberText(n)).join(' – ') ?? '—'}</td>
                <td>
                  {i && v.pairs
                    ? v.pairs === v.count
                      ? numberText(v.delta)
                      : numberText(v.delta) + ' *'
                    : '—'}
                </td>
                <td>{i ? v.better + ' / ' + v.equal + ' / ' + (v.pairs - v.equal - v.better) : '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function LabResult({ report: r, context }: { report: Experiment; context: StudyProps }) {
  const {
    job,
    log,
    thread: { route },
    manage,
    locked,
    viewCards,
  } = context
  const [error, fail] = useState('')
  const [copied, copy] = useState(false)
  const [busy, work] = useState(false)
  const origin = 'lab:' + job.id + ':' + r.id + ':' + r.time
  const existing = log.find((e) => e.card.origin === origin)
  const invalid = r.trials.filter((t) => t.value === undefined).length
  const task = async () => {
    work(true)
    try {
      await manage({
        kind: 'card',
        route: route.id,
        tip: route.tip,
        revision: route.journal?.length ?? 0,
        card: {
          origin,
          title: ('平衡复核 · ' + r.plan.question).slice(0, 100),
          detail: labNote(r),
          kind: 'task',
          state: 'open',
          priority: 'normal',
        },
        reason: '',
      })
    } catch (e) {
      fail(message(e))
    } finally {
      work(false)
    }
  }
  return (
    <>
      <div className="desk-intro">
        <small>
          实验结果 · {new Date(r.time).toLocaleString('zh-CN')} · {r.digest.slice(0, 10)}
        </small>
        <h3>{r.plan.question}</h3>
        <p>
          {metricTitle(r.plan)} · A {r.plan.direction === 'higher' ? '较高' : '较低'} 为优，最小差值{' '}
          {r.plan.margin}
          {r.plan.metric === 'win' ? ' 个百分点' : ''}
        </p>
        <small>
          {r.view.name} · {r.view.width} × {r.view.height} · 种子批次 {r.plan.series}
        </small>
      </div>
      <div className="study-message" role="status">
        {r.strategies.slice(1).map((s, i) => (
          <p key={s.fingerprint}>
            <strong>
              A 对 {letter(i + 1)} · {conclusion(r, i + 1)}
            </strong>
          </p>
        ))}
        <small>
          {r.trials.length} 局 · {invalid}{' '}
          局无效。只比较这些脚本在本批次中的表现，不代表玩家胜率或统计显著性。
        </small>
      </div>
      <Statistics report={r} split="training" />
      <Statistics report={r} split="holdout" />
      <small>
        均值、胜率仅按有效局统计。A 优势是同一种子下朝指定方向的平均差；优 / 平 / 劣按配对次数统计。
        {invalid > 0 && ' * 为部分配对，不用于得出结论。'}
      </small>
      <details className="desk-detail">
        <summary>逐局读数 · {r.trials.length} 局（含失败样本）</summary>
        <p>
          <small>
            每组首个种子复跑一次，复跑不计入样本量。首次明确胜负后停止；数值实验没有胜负时读末步。
          </small>
        </p>
        <div className="study-table">
          <table>
            <thead>
              <tr>
                <th>种子</th>
                <th>策略</th>
                <th>取样步</th>
                <th>结局</th>
                <th>读数</th>
                <th>备注</th>
              </tr>
            </thead>
            <tbody>
              {r.trials.map((v, i) => (
                <tr key={i}>
                  <th>{v.seed}</th>
                  <td>{letter(v.strategy)}</td>
                  <td>{v.at ?? '—'}</td>
                  <td>{outcomeText[v.result]}</td>
                  <td>{numberText(v.value)}</td>
                  <td className="lab-reason">
                    {v.rechecked ? '复跑 · ' : ''}
                    {v.reason ?? splitLabel[v.split]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <small>
          方案 {r.id.slice(0, 12)} ·{' '}
          {r.strategies.map((s, i) => letter(i) + ' ' + s.fingerprint.slice(0, 10)).join(' / ')}
        </small>
      </details>
      <div className="row wrap">
        {existing ? (
          <button onClick={() => viewCards(existing.id)}>
            查看复核任务
            <ArrowRight />
          </button>
        ) : (
          <button className="subtle" disabled={locked || busy} onClick={task}>
            转为复核任务
          </button>
        )}
        <button
          className="flat"
          onClick={() =>
            void api
              .copy(labNote(r))
              .then(() => copy(true))
              .catch((e) => fail(message(e)))
          }
        >
          <Copy />
          {copied ? '已复制' : '复制实验摘要'}
        </button>
        <span className="spacer" />
        <small>此版本保留最近 5 份实验，任务摘要随分支保存。</small>
      </div>
      {error && (
        <p role="alert" className="study-warning">
          {error}
        </p>
      )}
    </>
  )
}
