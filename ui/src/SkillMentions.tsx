import { useState, useEffect, type RefObject, type KeyboardEvent } from 'react'
import { BookOpen } from 'lucide-react'
import type { Preferences } from '../../src/desktop/preferences.js'
import type { SkillInfo } from '../../src/desktop/shared.js'
import { builtinSwitches } from '../../src/skill-options.js'
import { api } from './common.js'
import './mentions.css'

export function enabled(p: Preferences, { name, source }: SkillInfo) {
  if (source !== 'builtin') return p.extraSkills.includes(name)
  const key = builtinSwitches.get(name)
  return !!key && p[key]
}

// Complete only the token at the caret. Do not take Enter from an IME or
// reactivate a dismissed menu when the job emits another progress event.
export function useSkillMentions(
  input: RefObject<HTMLTextAreaElement | null>,
  value: string,
  write: (next: string) => void,
  prefs: Preferences,
) {
  const [list, update] = useState<SkillInfo[]>()
  const [caret, track] = useState(-1)
  const [index, select] = useState(0)
  const token = caret < 0 ? undefined : value.slice(0, caret).match(/\$([\w-]{0,64})$/)?.[1]
  const searching = token !== undefined
  useEffect(() => {
    if (!searching) return
    let active = true
    void api
      .skills()
      .then((items) => {
        if (active) update(items)
      })
      .catch(() => {
        if (active) update([])
      })
    return () => {
      active = false
    }
  }, [searching, prefs.extraSkills])
  const items = searching
    ? (list
        ?.filter((s) => enabled(prefs, s) && s.name.toLowerCase().includes(token.toLowerCase()))
        .slice(0, 6) ?? [])
    : []
  const highlight = Math.min(index, items.length - 1)
  function pick(name: string) {
    if (token === undefined || !input.current) return
    const head = value.slice(0, caret - token.length) + name + ' '
    const next = head + value.slice(caret)
    if (next.length > input.current.maxLength) return
    write(next)
    track(-1)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(head.length, head.length)
    })
  }
  const syncCaret = () => {
    const field = input.current
    track(field?.selectionStart === field?.selectionEnd ? (field?.selectionStart ?? -1) : -1)
    select(0)
  }
  return {
    events: {
      onInput: syncCaret,
      onSelect: syncCaret,
      onBlur() {
        track(-1)
      },
    },
    handle(e: KeyboardEvent<HTMLTextAreaElement>) {
      if (e.nativeEvent.isComposing) return false
      if (searching && e.key === 'Escape') {
        track(-1)
        e.preventDefault()
        return true
      }
      if (!items.length) return false
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        select((highlight + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
      } else if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey && !e.ctrlKey && !e.metaKey)
        pick(items[highlight].name)
      else return false
      e.preventDefault()
      return true
    },
    menu: items.length > 0 && (
      <div className="skill-menu" role="listbox" aria-label="选择技能">
        {items.map((item, i) => (
          <button
            type="button"
            role="option"
            aria-selected={i === highlight}
            key={item.name}
            title={item.description}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(item.name)}
          >
            <BookOpen />
            <span>{item.name}</span>
            <small>{item.description}</small>
          </button>
        ))}
      </div>
    ),
  }
}
