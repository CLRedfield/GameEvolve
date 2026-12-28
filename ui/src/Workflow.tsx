import { useStudio } from './Studio.js'
import { useState } from 'react'
import {
  BookOpen,
  ChevronDown,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleMinus,
  ListChecks,
  Pause,
  Play,
  Search,
  Square,
} from 'lucide-react'
import type { Command, Question, Step, Workflow } from '../../src/agent/contracts.js'
import { topics } from '../../src/agent/contracts.js'
import { active, api, Dialog, type Job } from './common.js'
import type { Draft, WriteDraft } from './threads.js'
import { strategyName } from './ModelControls.js'
import { playModes } from '../../src/agent/play-policy.js'
import './workflow.css'

export type Control = (command: Command) => Promise<boolean>
const tools: Record<Step['tool'], string> = {
  read: '读文件',
  consult: '查阅制作档案',
  analyze: '静态检查',
  search: '搜索',
  inspect: '检查界面',
  play: '实机试玩',
  ask: '询问',
  design: '设计',
  concept: '示意图',
  experiment: '试改',
  review: '评审',
  finish: '总结',
}
const states = {
  pending: ['待执行', Circle],
  running: ['执行中', CircleDashed],
  done: ['已完成', CircleCheck],
  skipped: ['已跳过', CircleMinus],
  failed: ['未通过', CircleAlert],
} as const

const methods = {
  layout: { preserve: '保留布局', local: '局部调整', recompose: '重组构图' },
  art: { preserve: '沿用画风', refine: '深化美术', redirect: '重定方向' },
  assets: { reuse: '复用素材', illustration: '独立插画' },
  interaction: { preserve: '保留交互', change: '改进交互' },
  rules: { preserve: '保持规则', change: '调整规则' },
  edit: { fragments: '片段编辑', file: '可重写文件' },
} as const

function Objectives({ flow }: { flow: Workflow }) {
  const { board, method } = flow
  if (!board) return null
  const d = board.diagnosis
  const byId = new Map(board.nodes.map((n) => [n.id, n.title]))
  return (
    <section className="goal-board" aria-label="当前目标和方法">
      {d && (
        <>
          <strong>{d.goal}</strong>
          {!!d.protect.length && <p>保留 · {d.protect.join('；')}</p>}
          {!!d.success.length && <p>验收 · {d.success.join('；')}</p>}
          {!!d.unknown.length && <p>待确认 · {d.unknown.join('；')}</p>}
          {d.hypotheses.map((h, i) => (
            <p key={i}>
              <strong>{{ open: '待验证', supported: '有支持证据', refuted: '已排除' }[h.status]}</strong>
              {' · '}
              {h.cause}
              <br />
              {h.evidence ?? h.check}
            </p>
          ))}
        </>
      )}
      {board.nodes.map((node) => {
        const blocked = node.after.filter((id) => !board.done.includes(id))
        const state = board.done.includes(node.id)
          ? '已通过'
          : board.active === node.id
            ? '执行中'
            : blocked.length
              ? '等待'
              : '可执行'
        return (
          <p key={node.id} aria-current={board.active === node.id ? 'step' : undefined}>
            <strong>{state}</strong> · {node.title}
            {node.optional ? '（可选）' : ''}
            {blocked.length > 0 && <small> · 依赖 {blocked.map((id) => byId.get(id)).join('、')}</small>}
          </p>
        )
      })}
      {method && (
        <p>
          方法 ·{' '}
          {Object.entries(method)
            .map(([k, v]) => (methods[k as keyof typeof methods] as Record<string, string>)[v])
            .join(' · ')}
        </p>
      )}
      {board.reason && (
        <small>
          第 {board.revision} 次计划更新 · {board.reason}
        </small>
      )}
    </section>
  )
}

export function ProductionPlan({ flow }: { flow: Workflow }) {
  const production = flow.production
  if (!production) return null
  const { design, proofs } = production
  const latest = proofs.at(-1)
  const outcomes = {
    observed: '操作已核实',
    complete: '逐项或连续进度已核实',
    sample: '仅抽测',
    endpoint: '终点已核实',
  }
  const done = new Map(proofs.map((proof) => [proof.stage, proof]))
  const complete = proofs.reduce((n, proof) => n + proof.coverage.length, 0)
  return (
    <section className="production" aria-label="游戏制作进度">
      <div className="production-heading">
        <strong>{design.title}</strong>
        <span>
          {complete} / {design.items.length} 项内容已验收
        </span>
      </div>
      <progress value={complete} max={design.items.length} aria-label="已验收内容" />
      <p>{design.vision}</p>
      <details>
        <summary>游戏策划 · 第 {production.revision} 版</summary>
        <dl>
          {[
            ['目标玩家', design.audience],
            ['操作', design.controls],
            ['核心循环', design.loop],
            ['预计体量', design.duration],
            ['节奏与成长', design.progression],
            ...design.journeys.map((j) => ['全程试玩', j.route]),
            ...design.systems.map((s) => [
              s.name,
              [s.rules, s.transitions, s.tuning].filter(Boolean).join(' · '),
            ]),
            ['视听方向', design.presentation],
          ].map(([key, value], i) => (
            <div key={i}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {production.decisions.map((v, i) => (
          <p key={i}>补充约定 · {v}</p>
        ))}
      </details>
      {design.architecture && (
        <details>
          <summary>工程结构 · {design.architecture.modules.length} 个模块</summary>
          <p>{design.architecture.choice}</p>
          {design.architecture.modules.map((m) => (
            <div key={m.path} className="production-item">
              <strong>
                {m.path}
                {m.kit ? ' · ' + m.kit : ''}
              </strong>
              <p>{m.role}</p>
              {!!m.needs?.length && <small>依赖 · {m.needs.join('、')}</small>}
            </div>
          ))}
        </details>
      )}
      {!!design.studies?.length && (
        <details>
          <summary>
            体验分析 · {latest?.measurements?.length ?? 0} / {design.studies.length}
          </summary>
          {design.studies.map((s) => {
            const m = latest?.measurements?.find((v) => v.id === s.id)
            return (
              <div key={s.id} className="production-item">
                <strong>{s.question}</strong>
                <p>
                  {s.key} · {s.measure} ·{' '}
                  {m ? m.value + '（' + m.routes + ' 条路线，' + m.observations + ' 次观测）' : '待验证'}
                </p>
                {m?.paths?.map((path) => (
                  <small key={path.route}>
                    {path.route} · {path.first} → {path.last} · {path.distinct} 种状态 · 最长连续{' '}
                    {path.plateau} 步未变
                  </small>
                ))}
                {(s.min !== undefined || s.max !== undefined) && (
                  <small>
                    要求 · {s.min ?? '−∞'} 至 {s.max ?? '∞'}
                  </small>
                )}
              </div>
            )
          })}
        </details>
      )}
      {!!production.lessons?.length && (
        <details>
          <summary>历史问题 · {production.lessons.length}</summary>
          {production.lessons.map((l, i) => (
            <p key={i}>
              {l.stage} · 第 {l.revision} 版 · {l.issue}
            </p>
          ))}
        </details>
      )}
      {design.stages.map((s) => {
        const proof = done.get(s.id)
        const active = flow.board?.active === s.id
        const waiting = s.after.filter((id) => !done.has(id))
        const state = proof ? '已验收' : active ? '制作中' : waiting.length ? '等待' : '待制作'
        return (
          <details key={s.id}>
            <summary>
              <span className={proof ? 'verified' : active ? 'working' : ''}>{state}</span>
              {s.title}
            </summary>
            <p>{s.approach}</p>
            {!!waiting.length && (
              <p>前置：{waiting.map((id) => design.stages.find((v) => v.id === id)?.title).join('、')}</p>
            )}
            {s.items.map((id) => {
              const item = design.items.find((v) => v.id === id)
              const tests = proof?.coverage.find((v) => v.item === id)
              const receipt = latest?.receipts?.find((v) => v.item === id)
              const rule = production.standards?.find((v) => v.item === id)
              return (
                item && (
                  <div key={id} className="production-item">
                    <strong>
                      {item.title} · {item.quantity} {item.unit}
                    </strong>
                    <p>{item.design}</p>
                    <p>{item.variety}</p>
                    <p>验收要求 · {item.acceptance}</p>
                    {item.generator && <p>生成规则 · {item.generator}</p>}
                    {rule && (
                      <p>
                        独立要求 · {rule.reason}
                        {rule.key && ' · ' + rule.key + ' = ' + rule.value}
                      </p>
                    )}
                    {item.catalog && (
                      <details>
                        <summary>
                          内容目录 · {receipt?.witnessed.length ?? 0} / {item.catalog.length} 项已核实
                        </summary>
                        {item.catalog.map((e) => (
                          <p key={e.id}>
                            {receipt?.witnessed.includes(e.id) ? '已核实' : '未逐项核实'} · {e.id} · {e.role}
                            {!!e.needs?.length && <small>前置 · {e.needs.join('、')}</small>}
                          </p>
                        ))}
                      </details>
                    )}
                    {receipt && (
                      <p>
                        {outcomes[receipt.scope]} · {receipt.routes.length} 条路线 · {receipt.actions} 次操作
                      </p>
                    )}
                    {proofs
                      .flatMap((p) => p.challenges ?? [])
                      .filter((c) => c.item === id)
                      .map((c, i) => (
                        <small key={i}>
                          独立复查 · {c.risk} · {c.key} = {String(c.value)}
                        </small>
                      ))}
                    {proof && tests && (
                      <>
                        <p className="verified">
                          验收结论 · {proof.findings.find((f) => f.item === id)?.reason}
                        </p>
                        {tests.count !== undefined && (!receipt || receipt.scope === 'sample') && (
                          <p>实测总量 + 玩法抽测，不代表逐个通关。</p>
                        )}
                        {tests.targets.map((index) => {
                          const t = proof.criteria.targets[index]
                          const reading = proof.readings.find((r) => r.target === index)
                          return (
                            t &&
                            reading && (
                              <small key={index}>
                                实测 · {t.scenario} / {t.step} · {t.key === '*' ? t.metric : t.key} ={' '}
                                {String(reading.value)}
                                {t.op === 'between' && '（要求 ' + t.value + ' – ' + t.upper + '）'}
                              </small>
                            )
                          )
                        })}
                      </>
                    )}
                  </div>
                )
              )
            })}
          </details>
        )
      })}
      <details>
        <summary>留给真人试玩的问题</summary>
        {design.playtest.map((v, i) => (
          <p key={i}>{v}</p>
        ))}
      </details>
    </section>
  )
}

export function TaskPlan({ job, control, disabled }: { job: Job; control: Control; disabled: boolean }) {
  const flow = job.workflow
  const live = active(job)
  if (!flow) return null
  const criteria = job.logs.findLast((line) => line.startsWith('验收约定 · '))
  const done = flow.steps.filter((step) => step.status === 'done').length
  const skipped = flow.steps.filter((step) => step.status === 'skipped').length
  const paused = !!(flow.paused || flow.question)
  return (
    <>
      <details className="task-plan">
        <summary aria-label="任务计划">
          <ListChecks />
          任务计划
          <small>
            {strategyName(flow.strategy)}
            {flow.usage && ' · ' + playModes[flow.usage.mode][0]}
            {flow.steps.length > 0 ? ' · ' + done + ' / ' + flow.steps.length : ''}
            {skipped ? ' · 跳过 ' + skipped : ''}
          </small>
          <ChevronDown />
        </summary>
        {!flow.steps.length && <small>{live ? '正在分析需求与可用资料…' : '本次未生成步骤。'}</small>}
        <Objectives flow={flow} />
        {criteria && <small>{criteria}</small>}
        <ol>
          {flow.steps.map((step) => {
            const [status, Icon] = states[step.status]
            const running = step.status === 'running'
            const label = running ? (!live ? '已中断' : paused ? '等待中' : status) : status
            return (
              <li key={step.id} data-state={step.status} aria-current={live && running ? 'step' : undefined}>
                <Icon className={live && running && !paused ? 'spin' : ''} aria-label={label} />
                <div>
                  {step.result ? (
                    <details>
                      <summary>
                        {step.title}
                        <ChevronDown />
                      </summary>
                      <p>{step.result}</p>
                    </details>
                  ) : (
                    step.title
                  )}
                </div>
                <small>{tools[step.tool]}</small>
                {step.optional && step.status === 'pending' && job.status === 'running' && (
                  <button
                    type="button"
                    className="flat"
                    disabled={disabled}
                    aria-label={'跳过：' + step.title}
                    onClick={() => control({ kind: 'skip', id: step.id })}
                  >
                    跳过
                  </button>
                )}
              </li>
            )
          })}
        </ol>
        {!!flow.events.length && (
          <details className="plan-events">
            <summary>
              计划调整与工具记录 · {flow.events.length}
              <ChevronDown />
            </summary>
            {flow.events.map((event, i) => (
              <p key={i}>{event}</p>
            ))}
          </details>
        )}
      </details>
      {!!flow.playtests?.length && (
        <details className="more-run trials">
          <summary>
            目标试玩 · {flow.playtests.filter((a) => a.outcome === 'verified').length} 条路线已复现
            {flow.usage &&
              ' · ' +
                playModes[flow.usage.mode][0] +
                ' · ' +
                flow.usage.attempts +
                ' 次本地尝试 / ' +
                flow.usage.episodes +
                ' 局（含复测）'}
            <ChevronDown />
          </summary>
          {flow.playtests.map((a, i) => (
            <div key={i} className="attempt" data-outcome={a.outcome}>
              <span>{i + 1}</span>
              <div>
                <strong>
                  {a.route} · {a.actions.join(' → ')}
                </strong>
                {a.target && a.target !== flow.playtests?.[i - 1]?.target && <small>{a.target}</small>}
                <p>{a.detail}</p>
              </div>
            </div>
          ))}
        </details>
      )}
      {!!flow.answers.length && (
        <details className="more-run">
          <summary>
            <CircleHelp />
            需求确认 · {flow.answers.length}
            <ChevronDown />
          </summary>
          <Decisions answers={flow.answers} />
        </details>
      )}
    </>
  )
}

export function PauseTask({
  flow,
  control,
  disabled,
}: {
  flow: Workflow
  control: Control
  disabled: boolean
}) {
  const resume = flow.paused || flow.pauseRequested
  const label = flow.paused ? '继续任务' : flow.pauseRequested ? '撤销暂停' : '暂停任务'
  return (
    <button
      type="button"
      className="icon"
      aria-label={label}
      title={resume ? label : '在下个安全点暂停，可继续发送引导'}
      disabled={disabled}
      onClick={() => control({ kind: resume ? 'resume' : 'pause' })}
    >
      {resume ? <Play /> : <Pause />}
    </button>
  )
}

type InterviewProps = {
  question: Question
  job: Job
  control: Control
  draft: Draft
  write: WriteDraft
  disabled: boolean
}

// A question is not a steering message. Its draft is scoped to the requesting
// turn and question id so an old selection can never answer the next question.
export function Interview({ question: q, job, control, draft, write, disabled }: InterviewProps) {
  const live = job.status === 'running'
  const state: NonNullable<Draft['reply']> =
    draft.reply?.job === job.id && draft.reply.question === q.id
      ? draft.reply
      : { job: job.id, question: q.id, text: '' }
  const { choice, text } = state
  const option = choice === undefined ? '' : q.options[choice]
  const answer = [option, text.trim()].filter(Boolean).join('\n')
  const ready = !!answer && answer.length <= 2000 && !disabled
  const respond = async (value: string, delegated = false) => {
    if (await control({ kind: 'answer', id: q.id, text: value, delegated })) write({ reply: undefined })
  }
  return (
    <form
      className="interview appear"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) void respond(answer)
      }}
    >
      <div className="question-body">
        <h3 id="question-title">{q.prompt}</h3>
        {q.reason && <p>{q.reason}</p>}
        {!!q.options.length && (
          <div role="radiogroup" aria-labelledby="question-title">
            {q.options.map((value, i) => (
              <label key={i}>
                <input
                  type="radio"
                  aria-label={value}
                  name="choice"
                  checked={choice === i}
                  disabled={disabled}
                  onChange={() => write({ reply: { ...state, choice: i } })}
                />
                <span>{value}</span>
                {q.recommended === i && <small>推荐</small>}
              </label>
            ))}
          </div>
        )}
      </div>
      <div className="row">
        <textarea
          aria-label="回答问题"
          rows={1}
          value={text}
          maxLength={2000}
          placeholder={option ? '可补充你的要求…' : '直接输入你的想法…'}
          readOnly={disabled}
          onChange={(e) => write({ reply: { ...state, text: e.target.value } })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing && !e.repeat) {
              e.preventDefault()
              if (ready) void respond(answer)
            }
          }}
        />
        {option && (
          <button
            type="button"
            className="flat"
            disabled={disabled}
            onClick={() => write({ reply: { ...state, choice: undefined } })}
          >
            清除选择
          </button>
        )}
      </div>
      {answer.length > 2000 && <p role="alert">选择与补充内容共计最多 2000 字，请精简后继续。</p>}
      <div className="row">
        {live && (
          <button
            type="button"
            className="icon stop-job"
            aria-label="停止任务"
            title="停止任务和后续队列"
            disabled={disabled}
            onClick={() => api.stop(job.id)}
          >
            <Square />
          </button>
        )}
        <small>{live ? '等待期间不调用模型' : '回答后将新建任务继续'}</small>
        <div className="grow" />
        <button
          type="button"
          className="flat"
          disabled={disabled}
          title="跳过这个问题，由助手决定"
          onClick={() => respond('这个问题交给 Agent 自行决定。', true)}
        >
          由你决定
        </button>
        <button type="submit" className="primary" disabled={!ready} title="Ctrl + Enter">
          回答并继续
        </button>
      </div>
    </form>
  )
}

function Decisions({ answers }: { answers: Workflow['answers'] }) {
  return (
    <dl className="decisions">
      {answers.map(({ question, answer }, i) => (
        <div key={i}>
          <dt>{question.prompt}</dt>
          <dd>{answer}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Knowledge({ turns, close }: { turns: Job[]; close: () => void }) {
  const [query, search] = useState('')
  const match = query.trim().toLowerCase()
  const studio = useStudio()
  const replaced = new Set(turns.filter((j) => j.forkRound).map((j) => j.parent))
  const lineage = turns.filter((j) => !replaced.has(j.id))
  const source = lineage.findLast((j) => j.workflow)
  const knowledge = source?.workflow?.knowledge ?? []
  const results = knowledge.filter((f) =>
    [f.title, f.detail, f.topic].some((v) => v.toLowerCase().includes(match)),
  )
  const decisions = new Map<string, Workflow['answers'][number]>()
  for (const job of lineage) {
    for (const entry of job.workflow?.answers ?? []) {
      if (entry.question.prompt.toLowerCase().includes(match) || entry.answer.toLowerCase().includes(match))
        decisions.set(entry.question.prompt, entry)
    }
  }
  return (
    <Dialog title="项目知识库" close={close}>
      <div className="form knowledge">
        <small>仅显示当前路线截至所选消息的记录。知识条目由 Agent 整理，需求确认保留你的回答。</small>
        <label className="row source-search">
          <Search />
          <input
            type="search"
            aria-label="搜索知识"
            placeholder="搜索玩法、技术或需求确认…"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        {!results.length && !decisions.size && (
          <p>{match ? '没有匹配的知识或回答。' : '当前路线暂无知识条目或需求确认。'}</p>
        )}
        {topics.map((topic) => {
          const items = results.filter((f) => f.topic === topic)
          return (
            items.length > 0 && (
              <section key={topic}>
                <h3>
                  <BookOpen />
                  {topic}
                </h3>
                {items.map(({ title, detail }, i) => (
                  <details key={i}>
                    <summary>{title}</summary>
                    <p>{detail}</p>
                    <button
                      className="flat"
                      onClick={() => {
                        close()
                        studio.open({ job: turns.at(-1), fact: { title, detail } })
                      }}
                    >
                      整理成经验
                    </button>
                  </details>
                ))}
              </section>
            )
          )
        })}
        {!!decisions.size && (
          <section>
            <h3>
              <CircleHelp />
              需求确认
            </h3>
            <Decisions answers={[...decisions.values()]} />
          </section>
        )}
      </div>
    </Dialog>
  )
}
