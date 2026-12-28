import { useState } from 'react'
import { Plus, X, Shuffle, FlaskConical } from 'lucide-react'
import { labPlan, letter, type LabOptions, type LabPlan } from '../../../src/studio/balance.js'

const batch = () => crypto.randomUUID().slice(0, 10)
export function LabForm({
  options,
  previous,
  history,
  submit,
}: {
  options: LabOptions
  previous?: LabPlan
  history: LabPlan[]
  submit: (p: LabPlan) => void
}) {
  const available = options.routes.filter((c) => !c.disabled)
  const [plan, edit] = useState<LabPlan>(
    () =>
      previous ?? {
        question: '策略 A 的胜率能否高于其他策略？',
        view: available[0]?.key ?? '',
        choices: available.slice(0, 2).map((s) => s.key),
        series: batch(),
        training: 3,
        holdout: 2,
        metric: 'win',
        direction: 'higher',
        margin: 0,
      },
  )
  const patch = (update: Partial<LabPlan>) => edit((p) => ({ ...p, ...update }))
  const spare = available.find((c) => !plan.choices.includes(c.key))
  const parsed = labPlan.safeParse(plan)
  const missing = [plan.view, ...plan.choices].some((k) => !available.some((r) => r.key === k))
  const strategy = (current: string, onChange: (key: string) => void, unique: boolean) => (
    <select value={current} onChange={(e) => onChange(e.target.value)}>
      {!available.some((s) => s.key === current) && <option value={current}>原路线已失效，请重新选择</option>}
      {options.routes.map((r) => (
        <option
          key={r.key}
          value={r.key}
          disabled={!!r.disabled || (unique && current !== r.key && plan.choices.includes(r.key))}
        >
          {r.label} · {r.width} × {r.height} · {r.steps} 步 {r.disabled && ' · ' + r.disabled}
        </option>
      ))}
    </select>
  )
  const repeat = history.some((p) => p.series === plan.series)
  const count = (plan.training + plan.holdout) * plan.choices.length
  if (available.length < 2)
    return (
      <div className="study-message">
        需要两条有输入和状态读口的 Web
        路线。可以在“演示与回归”中为同一个场景录制并保存两种走法，无需先加入正式回归。
      </div>
    )
  return (
    <>
      <div className="fields">
        <label className="across">
          待验证的假设
          <input
            value={plan.question}
            maxLength={180}
            onChange={(e) => patch({ question: e.target.value })}
          />
        </label>
        {plan.choices.map((v, i) => (
          <label key={i}>
            策略 {letter(i)}
            <span className="row">
              {strategy(
                v,
                (value) => {
                  const choices = plan.choices.slice()
                  choices[i] = value
                  patch({ choices })
                },
                true,
              )}
              {i >= 2 && (
                <button
                  aria-label={'移除策略 ' + letter(i)}
                  onClick={() => patch({ choices: plan.choices.filter((_, j) => j !== i) })}
                >
                  <X />
                </button>
              )}
            </span>
          </label>
        ))}
        <div className="row wrap across">
          <button
            className="subtle"
            disabled={!spare || plan.choices.length >= 4}
            onClick={() => spare && patch({ choices: [...plan.choices, spare.key] })}
          >
            <Plus />
            增加策略
          </button>
          <button
            className="flat"
            onClick={() => patch({ choices: [...plan.choices.slice(1), plan.choices[0]] })}
          >
            轮换对照顺序
          </button>
          <small>比较 A 和其余策略，自动交替执行顺序。</small>
        </div>
        <label>统一视口与入口{strategy(plan.view, (view) => patch({ view }), false)}</label>
        <label>
          比较指标
          <select
            value={plan.metric}
            onChange={(e) => {
              const metric = e.target.value as LabPlan['metric']
              patch({
                metric,
                direction: metric === 'distance' ? 'lower' : 'higher',
                field: metric === 'win' ? undefined : options.fields[0],
                target: metric === 'distance' ? 0 : undefined,
                margin: 0,
                question: [
                  '策略 A 的胜率能否高于其他策略？',
                  '策略 A 的结果能否更接近目标？',
                  '策略 A 的读数能否高于其他策略？',
                ].includes(plan.question)
                  ? metric === 'win'
                    ? '策略 A 的胜率能否高于其他策略？'
                    : metric === 'distance'
                      ? '策略 A 的结果能否更接近目标？'
                      : '策略 A 的读数能否高于其他策略？'
                  : plan.question,
              })
            }}
          >
            <option value="win">明确胜负 · 胜率</option>
            <option value="value">数值字段 · 均值</option>
            <option value="distance">与目标值的绝对偏差</option>
          </select>
        </label>
        {plan.metric !== 'win' && (
          <label>
            状态字段
            <input
              list="lab-fields"
              placeholder="例如 score"
              value={plan.field ?? ''}
              onChange={(e) => patch({ field: e.target.value })}
            />
            <datalist id="lab-fields">
              {options.fields.map((key) => (
                <option key={key}>{key}</option>
              ))}
            </datalist>
          </label>
        )}
        {plan.metric === 'distance' && (
          <label>
            目标值
            <input
              type="number"
              value={plan.target ?? ''}
              onChange={(e) => patch({ target: e.target.value === '' ? undefined : e.target.valueAsNumber })}
            />
          </label>
        )}
        <label>
          优势方向
          <select
            disabled={plan.metric === 'distance'}
            value={plan.direction}
            onChange={(e) => patch({ direction: e.target.value as LabPlan['direction'] })}
          >
            <option value="higher">A 较高</option>
            <option value="lower">A 较低</option>
          </select>
        </label>
        <label>
          最小差值{plan.metric === 'win' && '（百分点）'}
          <input
            min={0}
            type="number"
            value={Number.isFinite(plan.margin) ? plan.margin : ''}
            onChange={(e) => patch({ margin: e.target.valueAsNumber })}
          />
        </label>
        <label>
          探索组开局数
          <input
            type="number"
            min={2}
            max={12}
            value={plan.training || ''}
            onChange={(e) => patch({ training: e.target.valueAsNumber })}
          />
        </label>
        <label>
          留出组开局数
          <input
            type="number"
            min={2}
            max={8}
            value={plan.holdout || ''}
            onChange={(e) => patch({ holdout: e.target.valueAsNumber })}
          />
        </label>
        <label>
          种子批次
          <input maxLength={36} value={plan.series} onChange={(e) => patch({ series: e.target.value })} />
        </label>
        <div className="row">
          <button className="subtle" onClick={() => patch({ series: batch() })}>
            <Shuffle />
            换一批种子
          </button>
        </div>
      </div>
      <div className="study-message">
        <strong>每对策略用同一开局</strong>
        <p>
          沿用动作和等待，不把原断言当作策略。首次明确结局就停止；没读到胜负时，仅数值指标可取末步。两组各复跑首个种子，发现漂移或缺失时不下结论。
        </p>
        <small>仅固定 Math.random 和游戏主动读取的种子。不能控制真实时间或系统随机源；不代替正式回归。</small>
      </div>
      {repeat && <small>此批次已用过，重跑是复核，不是新的独立样本。</small>}
      {(!parsed.success || missing) && (
        <p className="study-warning">
          {missing
            ? '有路线不可用，请重新选择。'
            : !parsed.success
              ? parsed.error.issues[0].message.match(/[一-龥]/)
                ? parsed.error.issues[0].message
                : '请核对指标、种子和开局数。种子限英文、数字、下划线和短横线。'
              : null}
        </p>
      )}
      <div className="row wrap">
        <small>
          {Number.isFinite(count) ? count : 0} 局 + {2 * plan.choices.length} 次复跑 ·
          两组单独计算，差值为零不算优势
        </small>
        <span className="spacer" />
        <button
          className="primary"
          disabled={!parsed.success || missing}
          onClick={() => parsed.success && submit(parsed.data)}
        >
          <FlaskConical />
          运行实验
        </button>
      </div>
    </>
  )
}
