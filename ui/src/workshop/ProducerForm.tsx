import { useState } from 'react'
import { ArrowUp, ArrowDown, Plus, Trash2, GitBranch, ShieldCheck } from 'lucide-react'
import { producerPlan, type Milestone, type ProducerPlan } from '../../../src/studio/producer.js'
import type { Brief } from '../../../src/studio/changes.js'
import type { Entry } from '../../../src/studio/journal.js'
import type { ProjectProps } from './ProjectDesk.js'
import { api, message, type Job } from '../common.js'

const baseline: Milestone = {
  kind: 'check',
  instruction: '核对当前版本全部回归路线',
  rounds: 0,
  review: false,
}
const change: Milestone = { kind: 'improve', instruction: '', rounds: 2, review: true }
function literal(text: string) {
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value
  } catch {
    /* Unquoted labels are plain strings. */
  }
  return text.trim()
}
type Props = Pick<ProjectProps, 'models' | 'prefs' | 'created' | 'close'> & {
  job: Job
  brief: Brief
  tasks: Entry[]
  cancel?: () => void
}
export function ProducerForm({ job, brief, tasks, cancel, models, prefs, created, close }: Props) {
  const prior = job.producer?.plan
  const routes = brief.routes
  const measurable = routes.filter((r) => r.hasState)
  const initial = measurable[0] ?? routes[0]
  const checks = routes.reduce((n, r) => n + r.checks, 0)
  const available = prefs.localOnly ? [] : models.filter((m) => m.vision && m.subscription)
  const [goal, describe] = useState(prior?.goal ?? '')
  const [steps, edit] = useState<Milestone[]>(prior?.steps ?? [baseline])
  const [minutes, time] = useState(prior?.minutes ?? prefs.budgetMinutes ?? 30)
  const [calls, limit] = useState(Math.min(prior?.maxCalls || 30, prefs.maxCalls))
  const [model, select] = useState(prior?.model || prefs.selectedModel)
  const [minChecks, setMinChecks] = useState(prior?.minChecks ?? checks)
  const [bothOutcomes, setBothOutcomes] = useState(prior?.bothOutcomes ?? false)
  const [measured, measure] = useState(!!prior?.target)
  const [test, setTest] = useState<NonNullable<ProducerPlan['target']>>(
    prior?.target ?? {
      scenario: initial.name,
      step: initial.frames.at(-1)!,
      field: '',
      op: 'eq',
      value: '',
    },
  )
  const [expected, expect] = useState(prior?.target ? JSON.stringify(prior.target.value) : '')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const edits = steps.filter((s) => s.kind === 'improve')
  const online = !!edits.length
  const selected = measurable.find((r) => r.name === test.scenario) ?? initial
  const chosen = available.some((m) => m.provider + ':' + m.id === model)
  function update(i: number, changes: Partial<Milestone>) {
    edit(steps.map((s, n) => (n === i ? { ...s, ...changes } : s)))
  }
  function reorder(from: number, to: number) {
    const next = steps.slice()
    next.splice(to, 0, ...next.splice(from, 1))
    edit(next)
  }
  async function start() {
    if (online && !chosen) return fail('请在模型列表中明确选择可用订阅，或移除改进阶段。')
    if (measured && (!expected.trim() || !test.field.trim())) return fail('请填写字段和预期值。')
    const parsed = producerPlan.safeParse({
      goal,
      minutes,
      model: online ? model : '',
      maxCalls: online ? calls : 0,
      steps,
      minChecks,
      bothOutcomes,
      target: measured ? { ...test, value: literal(expected) } : undefined,
    })
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return fail(issue.code === 'custom' ? issue.message : '请填好制作目标、各阶段说明、验收值和预算。')
    }
    wait(true)
    fail('')
    try {
      const next = await api.produce(job.id, parsed.data)
      if (next) {
        close()
        created(next)
      }
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="producer-form">
      <div className="producer-intro">
        <strong>安排制作计划</strong>
        <small>
          {brief.name} · {routes.length} 条回归路线 · {checks} 条项目自带的状态与文案断言
        </small>
        {tasks.length > 0 && (
          <label>
            从待办选取目标
            <select
              value=""
              onChange={(e) => {
                const task = tasks.find((t) => t.id === e.target.value)?.card
                if (task) describe([task.title, task.detail].filter(Boolean).join('。').slice(0, 600))
              }}
            >
              <option value="">选择任务或问题…</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.card.title}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          制作目标
          <textarea
            placeholder="例如：让新玩家看清过载风险，保留原有胜负规则"
            value={goal}
            maxLength={600}
            rows={2}
            onChange={(e) => describe(e.target.value)}
          />
        </label>
      </div>
      <div className="producer-sequence">
        <div className="row wrap">
          <strong>制作顺序</strong>
          <span className="spacer" />
          <small>最多 6 阶段，另加交付验收</small>
        </div>
        {steps.map((step, i) => (
          <div className="producer-draft-step" key={i}>
            <div className="row wrap">
              <b>{i + 1}</b>
              <strong>{step.kind === 'check' ? '本地回归' : '模型改进'}</strong>
              {step.kind === 'improve' && (
                <label className="row">
                  <input
                    aria-label={'阶段 ' + (i + 1) + ' 轮数'}
                    type="number"
                    min={1}
                    max={10}
                    value={step.rounds || ''}
                    onChange={(e) => update(i, { rounds: +e.target.value })}
                  />
                  轮
                </label>
              )}
              <label className="row">
                <input
                  type="checkbox"
                  checked={step.review}
                  onChange={(e) => update(i, { review: e.target.checked })}
                />
                做完等我验收
              </label>
              <span className="spacer" />
              <button
                className="icon"
                aria-label={'上移阶段 ' + (i + 1)}
                disabled={!i}
                onClick={() => reorder(i, i - 1)}
              >
                <ArrowUp />
              </button>
              <button
                className="icon"
                aria-label={'下移阶段 ' + (i + 1)}
                disabled={i === steps.length - 1}
                onClick={() => reorder(i, i + 1)}
              >
                <ArrowDown />
              </button>
              <button
                className="icon"
                aria-label={'移除阶段 ' + (i + 1)}
                onClick={() => edit(steps.filter((_, n) => n !== i))}
              >
                <Trash2 />
              </button>
            </div>
            {step.kind === 'check' ? (
              <small>复测全部现有路线，不解释文字要求，也不修改工程。</small>
            ) : (
              <textarea
                rows={2}
                aria-label={'阶段 ' + (i + 1) + ' 改进要求'}
                maxLength={600}
                placeholder="这一阶段具体改什么？没有保留实测改动就会停止。"
                value={step.instruction}
                onChange={(e) => update(i, { instruction: e.target.value })}
              />
            )}
          </div>
        ))}
        <div className="row wrap">
          <button className="subtle" disabled={steps.length >= 6} onClick={() => edit([...steps, baseline])}>
            <Plus />
            本地回归
          </button>
          <button
            className="subtle"
            disabled={steps.length >= 6 || !available.length}
            onClick={() => edit([...steps, { ...change, instruction: online ? '' : goal }])}
          >
            <Plus />
            模型改进
          </button>
          {!available.length && (
            <small>{prefs.localOnly ? '仅本地模式' : '连接支持视觉的订阅后可添加改进阶段'}</small>
          )}
        </div>
      </div>
      <div className="producer-spec">
        <div className="row">
          <ShieldCheck />
          <strong>最后 · 独立复测与交付</strong>
        </div>
        <small>从封存版本重新跑两次，核对状态与问题，再由你确认目标是否实现。</small>
        <div className="fields">
          <label>
            最低状态与文案断言数
            <input
              type="number"
              min={0}
              max={100000}
              value={minChecks}
              onChange={(e) => setMinChecks(+e.target.value)}
            />
          </label>
          <label>
            总运行时间（分钟）
            <input
              type="number"
              min={1}
              max={1440}
              value={minutes || ''}
              onChange={(e) => time(+e.target.value)}
            />
          </label>
          {online && (
            <>
              <label>
                指定订阅模型
                <select value={chosen ? model : ''} onChange={(e) => select(e.target.value)}>
                  <option value="">选择订阅模型…</option>
                  {available.map((m) => {
                    const key = m.provider + ':' + m.id
                    return (
                      <option key={key} value={key}>
                        {m.name} · {m.provider}
                      </option>
                    )
                  })}
                </select>
              </label>
              <label>
                总调用次数（最多 {prefs.maxCalls}）
                <input
                  type="number"
                  min={edits.length}
                  max={prefs.maxCalls}
                  value={calls || ''}
                  onChange={(e) => limit(+e.target.value)}
                />
              </label>
              <small className="across">
                包括失败请求和重试。每个后续改进阶段至少预留 1 次；单阶段也受设置上限限制。不会生图或使用付费
                API。
              </small>
            </>
          )}
        </div>
        <label className="row">
          <input type="checkbox" checked={bothOutcomes} onChange={(e) => setBothOutcomes(e.target.checked)} />
          交付时须同时复现胜利和失败
        </label>
        <label className="row">
          <input
            type="checkbox"
            disabled={!measurable.length}
            checked={measured}
            onChange={(e) => measure(e.target.checked)}
          />
          指定一步必须达到的游戏状态
          {!measurable.length && <small>需要至少一条已配置只读状态接口的路线</small>}
        </label>
        {measured && (
          <div className="fields">
            <label>
              验收路线
              <select
                value={test.scenario}
                onChange={(e) => {
                  const route = measurable.find((s) => s.name === e.target.value)!
                  setTest({ ...test, scenario: route.name, step: route.frames.at(-1)! })
                }}
              >
                {measurable.map((r) => (
                  <option key={r.name}>{r.name}</option>
                ))}
              </select>
            </label>
            <label>
              验收步骤
              <select value={test.step} onChange={(e) => setTest({ ...test, step: e.target.value })}>
                {selected.frames.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </label>
            <label>
              状态字段
              <input
                value={test.field}
                maxLength={96}
                placeholder="例如 status"
                onChange={(e) => setTest({ ...test, field: e.target.value })}
              />
            </label>
            <label>
              比较方式
              <select
                value={test.op}
                onChange={(e) => setTest({ ...test, op: e.target.value as typeof test.op })}
              >
                <option value="eq">等于</option>
                <option value="gte">至少</option>
                <option value="lte">至多</option>
              </select>
            </label>
            <label className="across">
              预期值
              <input
                value={expected}
                placeholder="例如 won、true 或 7"
                maxLength={200}
                onChange={(e) => expect(e.target.value)}
              />
              <small>数字、true 和 false 按对应类型匹配。纯文本数字请用双引号。</small>
            </label>
          </div>
        )}
      </div>
      {error && (
        <div className="producer-error" role="alert">
          {error}
        </div>
      )}
      <div className="row wrap">
        {cancel && (
          <button className="flat" onClick={cancel}>
            返回
          </button>
        )}
        <small>{online ? edits.length + ' 个改进阶段' : '纯本地 · 0 次调用'} · 仅导出副本</small>
        <span className="spacer" />
        <button className="primary" disabled={busy} onClick={() => void start()}>
          <GitBranch />
          {busy ? '核对授权中…' : '确认并开制作分支'}
        </button>
      </div>
    </div>
  )
}
