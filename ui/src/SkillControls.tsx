import { useEffect, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import type { Preferences } from '../../src/desktop/preferences.js'
import type { SkillInfo } from '../../src/desktop/shared.js'
import { selectedParameter, type SkillOptions, type SkillParameter } from '../../src/skill-options.js'
import { api, Dialog } from './common.js'
import { enabled } from './SkillMentions.js'
import './skill-controls.css'

type Field = { skill: string; parameter: SkillParameter }
type ValueProps = { value: SkillOptions; onChange: (value: SkillOptions) => void }

export function skillFields(list: SkillInfo[], p: Preferences): Field[] {
  return list
    .filter((s) => enabled(p, s))
    .flatMap((s) => (s.parameters ?? []).map((parameter) => ({ skill: s.name, parameter })))
}

export function ParameterControl({
  field: { skill, parameter },
  value,
  onChange,
  expanded = false,
}: ValueProps & { field: Field; expanded?: boolean }) {
  const { key, label, description, choices } = parameter
  const current = choices.find((c) => c.value === selectedParameter(skill, parameter, value))
  const defaultLabel = choices.find((c) => c.value === parameter.default)?.label
  const auto = choices.some((c) => c.offersEntry)
    ? '由 Agent 依据实机和目标选择布局幅度，画风和代码策略独立。'
    : '由 Agent 按需使用技能，未指定时采用「' + defaultLabel + '」。'
  const hint = current?.description ?? auto
  const select = (id: string) => {
    const next = { ...value, [skill]: { ...value[skill] } }
    if (!id && skill === 'mini-game-design' && key === 'scope') next[skill][key] = 'auto'
    else if (id) next[skill][key] = id
    else {
      delete next[skill][key]
      if (!Object.keys(next[skill]).length) delete next[skill]
    }
    onChange(next)
  }
  const options = [{ label: '自动', value: '', description: auto }, ...choices]
  const compact = choices.length <= 4 && choices.every((c) => c.label.length <= 4)
  return (
    <div className={'skill-param' + (expanded ? ' expanded' : '')} title={description + ' · ' + skill}>
      {!expanded && <span className="param-title">{label}</span>}
      {compact ? (
        <div className="param-switch" role="group" aria-label={label}>
          {options.map((c) => (
            <button
              type="button"
              key={c.value}
              aria-pressed={(current?.value ?? '') === c.value}
              title={c.description}
              onClick={() => select(c.value)}
            >
              {c.label}
            </button>
          ))}
        </div>
      ) : (
        <select
          aria-label={label}
          title={hint}
          value={current?.value ?? ''}
          onChange={(e) => select(e.target.value)}
        >
          {options.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      )}
      {expanded && <small>{hint}</small>}
    </div>
  )
}

type EntryChoice = { id: string; approved?: string; setApproved: (entry?: string) => void }

// Independent of the skill text. Only the host resolves the entry of this
// particular version; unmounting or changing versions clears the grant.
function EntryPermission({ id, approved, setApproved }: EntryChoice) {
  const [name, setName] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    void api
      .entryCandidate(id)
      .then((value) => {
        if (active) setName(value)
      })
      .catch(() => {})
    return () => {
      active = false
      setApproved(undefined)
    }
  }, [id, setApproved])
  if (!name) return null
  return (
    <label
      className="entry-grant"
      title={'允许将 ' + name + ' 发送给 Pi 并加入新版本及后续版本的可编辑范围。旧版本不变。'}
    >
      <input
        type="checkbox"
        checked={approved === name}
        onChange={(e) => setApproved(e.target.checked ? name : undefined)}
      />
      <span>新版本允许编辑 {name}</span>
    </label>
  )
}

export function SkillControls({
  prefs,
  value,
  onChange,
  entry,
}: ValueProps & { prefs: Preferences; entry?: EntryChoice }) {
  const [list, set] = useState<SkillInfo[]>([])
  const [open, show] = useState(false)
  useEffect(() => {
    let current = true
    void api
      .skills()
      .then((items) => {
        if (current) set(items)
      })
      .catch(() => {
        if (current) set([])
      })
    return () => {
      current = false
    }
  }, [prefs])
  const fields = skillFields(list, prefs)
  if (!fields.length) return null
  const [main, ...rest] = fields
  const offer =
    entry &&
    fields.some(({ skill, parameter }) =>
      parameter.choices.some((c) => c.offersEntry && c.value === selectedParameter(skill, parameter, value)),
    )
  const props = { value, onChange }
  return (
    <div className="skill-controls">
      <ParameterControl {...props} field={main} />
      {offer && <EntryPermission key={entry.id} {...entry} />}
      {rest.length > 0 && (
        <button
          type="button"
          className="icon"
          title="更多技能参数"
          aria-label="更多技能参数"
          onClick={() => show(true)}
        >
          <SlidersHorizontal />
        </button>
      )}
      {open && (
        <Dialog title="本次技能参数" close={() => show(false)}>
          <div className="form">
            {fields.map((field) => (
              <div className="stack" key={field.skill + ':' + field.parameter.key}>
                <strong>{field.parameter.label}</strong>
                <small>
                  {field.skill} · {field.parameter.description}
                </small>
                <ParameterControl {...props} field={field} expanded />
              </div>
            ))}
            <button type="button" className="primary" onClick={() => show(false)}>
              完成
            </button>
          </div>
        </Dialog>
      )}
    </div>
  )
}
