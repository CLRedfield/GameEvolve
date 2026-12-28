import { useState, useEffect } from 'react'
import { api, message } from '../common.js'
import { LabForm } from './LabForm.js'
import { LabResult } from './LabResult.js'
import { jobLabel, type StudyProps } from './Cards.js'
import { useStudy, useDeskHead } from './useStudy.js'
import type { LabOptions, LabPlan } from '../../../src/studio/balance.js'

export function Lab({ context }: { context: StudyProps }) {
  const { job } = context
  const [options, read] = useState<LabOptions>()
  const [error, fail] = useState('')
  const [reports, save] = useState(job.experiments ?? [])
  const [index, select] = useState(0)
  const [editing, edit] = useState(!reports.length)
  const [prior, load] = useState<LabPlan>()
  const [counts, progress] = useState([0, 0])
  const study = useStudy(job.id)
  const active = reports[index]
  const head = useDeskHead(study.busy ? 'busy' : editing ? 'setup' : 'report')
  useEffect(() => {
    let open = true
    api
      .labOptions(job.id)
      .then((data) => {
        if (open) read(data)
      })
      .catch((e) => {
        if (open) fail(message(e))
      })
    const off = api.studyProgress((id, n, total) => {
      if (id === job.id) progress([n, total])
    })
    return () => {
      open = false
      off()
    }
  }, [job.id])
  function submit(plan: LabPlan) {
    progress([0, (plan.training + plan.holdout + 2) * plan.choices.length])
    void study.run(
      () => api.experiment(job.id, plan),
      (r) => {
        save((entries) => [r, ...entries].slice(0, 5))
        select(0)
        edit(false)
      },
    )
  }
  const fresh = (p?: LabPlan) => {
    load(p)
    edit(true)
  }
  return (
    <>
      <div className="row wrap" ref={head}>
        <div>
          <strong>平衡实验</strong>
          <p>
            <small>{jobLabel(job)} · Web 离线 · 不调用模型</small>
          </p>
        </div>
        <span className="spacer" />
        {editing ? (
          active && (
            <button className="subtle" disabled={study.busy} onClick={() => edit(false)}>
              返回结果
            </button>
          )
        ) : (
          <>
            <button className="flat" onClick={() => fresh()}>
              新实验
            </button>
            <button className="subtle" onClick={() => fresh(active.plan)}>
              沿用设置
            </button>
          </>
        )}
      </div>
      {(error || study.error) && (
        <p className="study-warning" role="alert">
          {error || study.error}
        </p>
      )}
      {study.busy && (
        <div className="study-message" role="status">
          <div className="row wrap">
            <strong>
              正在回放 · {counts[0]} / {counts[1]}
            </strong>
            <span className="spacer" />
            <button onClick={study.stop}>停止实验 · {study.elapsed} 秒</button>
          </div>
          <progress value={counts[0]} max={counts[1]} />
          <small>含复跑。离开页面将取消，不覆盖历史记录。</small>
        </div>
      )}
      {editing ? (
        <fieldset disabled={study.busy} className="card-edit">
          {options ? (
            <LabForm
              options={options}
              previous={prior}
              history={reports.map((r) => r.plan)}
              submit={submit}
            />
          ) : (
            !error && <small>正在读取路线…</small>
          )}
        </fieldset>
      ) : (
        <>
          {reports.length > 1 && (
            <label>
              历史实验
              <select value={index} onChange={(e) => select(Number(e.target.value))}>
                {reports.map((r, i) => (
                  <option key={r.time} value={i}>
                    {new Date(r.time).toLocaleString('zh-CN')} · {r.plan.series} · {r.plan.question}
                  </option>
                ))}
              </select>
            </label>
          )}
          <LabResult key={active.time} report={active} context={context} />
        </>
      )}
    </>
  )
}
