import { Check, Monitor, Moon, Sun } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Preferences } from '../../../src/desktop/preferences.js'

export const swatches = {
  orange: ['日落橙', '#e95224'],
  blue: ['深海蓝', '#236ae3'],
  green: ['松石绿', '#138363'],
  purple: ['鸢尾紫', '#8055d3'],
  rose: ['莓果红', '#ce4163'],
} as const
const appearances = [
  ['light', '浅色', Sun],
  ['dark', '深色', Moon],
  ['system', '跟随系统', Monitor],
] as const

export type Change = (patch: Partial<Preferences>) => void
export type Item = { label: string; note: string; control: ReactNode; stack?: boolean; keywords?: string }
export type Section = { id: string; label: string; items: Item[] }

export function fields(p: Preferences, change: Change) {
  function toggle(
    key: { [K in keyof Preferences]: Preferences[K] extends boolean ? K : never }[keyof Preferences],
    label: string,
    note: string,
    disabled = false,
  ): Item {
    return {
      label,
      note,
      control: (
        <button
          type="button"
          role="switch"
          aria-label={label}
          aria-checked={p[key]}
          disabled={disabled}
          onClick={() => change({ [key]: !p[key] })}
        >
          <i />
        </button>
      ),
    }
  }
  function select<
    K extends
      | 'notifications'
      | 'startup'
      | 'mode'
      | 'submitKey'
      | 'browser'
      | 'density'
      | 'imageMode'
      | 'visualReview'
      | 'writeMode',
  >(key: K, label: string, note: string, choices: Record<Preferences[K], string>, disabled = false): Item {
    return {
      label,
      note,
      keywords: Object.values(choices).join(' '),
      control: (
        <select
          aria-label={label}
          value={p[key]}
          disabled={disabled}
          onChange={(e) => change({ [key]: e.target.value })}
        >
          {Object.entries<string>(choices).map(([value, name]) => (
            <option value={value} key={value}>
              {name}
            </option>
          ))}
        </select>
      ),
    }
  }
  function number(
    key:
      | 'patience'
      | 'rounds'
      | 'budgetMinutes'
      | 'maxP95Ms'
      | 'timeout'
      | 'reserveGB'
      | 'reserveMB'
      | 'cacheSlots'
      | 'maxCalls'
      | 'evidenceDays',
    label: string,
    note: string,
    min: number,
    max: number,
    unit: string,
  ): Item {
    return {
      label,
      note,
      control: (
        <div className="pref-number">
          <input
            type="number"
            aria-label={label}
            min={min}
            max={max}
            step={key === 'maxP95Ms' ? 'any' : 1}
            placeholder="不限"
            value={p[key] ?? ''}
            onChange={(e) => change({ [key]: e.target.value === '' ? null : Number(e.target.value) })}
          />
          <span>{unit}</span>
        </div>
      ),
    }
  }
  return { toggle, select, number }
}

export function Visuals(p: Preferences, change: Change): Item[] {
  const { select, toggle } = fields(p, change)
  return [
    {
      label: '主题',
      note: '',
      stack: true,
      keywords: '外观 深色 浅色 跟随系统',
      control: (
        <div className="theme-choices">
          {appearances.map(([value, label, Icon]) => (
            <button
              key={value}
              className={'theme-preview ' + value}
              aria-pressed={p.theme === value}
              onClick={() => change({ theme: value })}
            >
              <span className="mini-window" aria-hidden>
                <span className="mini-nav">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="mini-canvas">
                  <i />
                  <i />
                  <i />
                </span>
              </span>
              <span className="mini-label">
                <Icon />
                {label}
                {p.theme === value && <Check />}
              </span>
            </button>
          ))}
        </div>
      ),
    },
    {
      label: '强调色',
      note: '用于主要操作和已选状态。',
      control: (
        <div className="swatches">
          {(Object.keys(swatches) as Preferences['accent'][]).map((color) => (
            <button
              key={color}
              title={swatches[color][0]}
              aria-label={swatches[color][0]}
              aria-pressed={p.accent === color}
              style={{ backgroundColor: swatches[color][1] }}
              onClick={() => change({ accent: color })}
            >
              {p.accent === color && <Check />}
            </button>
          ))}
        </div>
      ),
    },
    select('density', '列表密度', '调整侧栏和运行历史的行间距。', { regular: '标准', compact: '紧凑' }),
    toggle('quietMotion', '减少界面动效', '关闭工作台过渡和悬浮动画，不影响游戏回放。'),
    toggle('sidebar', '启动时展开侧栏', '随时按 Ctrl+B 切换。'),
  ]
}

export function Viewport({ prefs: p, change }: { prefs: Preferences; change: Change }) {
  const presets = [
    [1280, 720],
    [1920, 1080],
    [1024, 768],
    [390, 844],
    [720, 1280],
  ]
  return (
    <div className="viewport-edit">
      <div className="row">
        <input
          aria-label="视口宽度"
          type="number"
          min={240}
          max={4096}
          value={p.width || ''}
          onChange={(e) => change({ width: +e.target.value })}
        />
        <span>×</span>
        <input
          aria-label="视口高度"
          type="number"
          min={200}
          max={4096}
          value={p.height || ''}
          onChange={(e) => change({ height: +e.target.value })}
        />
        <small>px</small>
      </div>
      <div className="row wrap">
        {presets.map(([width, height]) => (
          <button
            key={width}
            className="subtle"
            aria-pressed={p.width === width && p.height === height}
            onClick={() => change({ width, height })}
          >
            {width} × {height}
          </button>
        ))}
      </div>
    </div>
  )
}
