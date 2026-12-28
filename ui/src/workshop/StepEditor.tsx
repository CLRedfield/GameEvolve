import { ArrowDown, ArrowUp, Trash2, Flag } from 'lucide-react'
import type { Action, Gesture, TourResult } from '../../../src/studio/tours.js'

const defaults: Record<Gesture['kind'], Gesture> = {
  click: { kind: 'click', click: '#start' },
  key: { kind: 'key', key: 'Space' },
  point: { kind: 'point', point: [0, 0] },
  drag: { kind: 'drag', point: [0, 0], drag_to: [50, 50], hold_ms: 300 },
  wait: { kind: 'wait' },
}
const names = { click: '点击按钮', key: '按键', point: '点按坐标', drag: '画布拖动', wait: '等候观察' }
type Props = {
  index: number
  count: number
  action: Action
  update: (a: Action) => void
  move: (place: number) => void
  remove: () => void
  frame?: TourResult['frames'][number]
  state: boolean
}
function parseValue(text: string) {
  if (/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?)$/.test(text)) return JSON.parse(text)
  return text
}
export function StepEditor({ action, index, count, frame, update, move, remove, state }: Props) {
  const g = action.gesture,
    c = action.check
  const set = (gesture: Gesture) => update({ ...action, gesture })
  const point = (key: 'point' | 'drag_to', coords: [number, number]) =>
    coords.map((n, i) => (
      <label key={key + i}>
        {key === 'point' ? '起点' : '终点'} {'XY'[i]}
        <input
          type="number"
          value={n}
          min={0}
          max={4095}
          onChange={(e) => set({ ...g, [key]: coords.map((m, j) => (i === j ? Number(e.target.value) : m)) })}
        />
      </label>
    ))
  return (
    <section className="edit-step">
      <div className="row">
        <strong>第 {index + 1} 步</strong>
        <span className="spacer" />
        <button className="icon" aria-label="上移此步" disabled={!index} onClick={() => move(index - 1)}>
          <ArrowUp />
        </button>
        <button
          className="icon"
          aria-label="下移此步"
          disabled={index === count - 1}
          onClick={() => move(index + 1)}
        >
          <ArrowDown />
        </button>
        <button className="icon" aria-label="移除此步" onClick={remove}>
          <Trash2 />
        </button>
      </div>
      <div className="fields">
        <label>
          动作
          <select value={g.kind} onChange={(e) => set(defaults[e.target.value as Gesture['kind']])}>
            {Object.entries(names).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          操作后等候（ms）
          <input
            type="number"
            min="0"
            max="10000"
            value={action.delay}
            onChange={(e) => update({ ...action, delay: Number(e.target.value) })}
          />
        </label>
        {g.kind === 'click' && (
          <label className="across">
            按钮 ID
            <input
              value={g.click}
              placeholder="#play"
              onChange={(e) => set({ ...g, click: e.target.value })}
            />
          </label>
        )}
        {g.kind === 'key' && (
          <label>
            按键
            <input value={g.key} onChange={(e) => set({ ...g, key: e.target.value })} />
          </label>
        )}
        {(g.kind === 'key' || g.kind === 'drag') && (
          <label>
            按住（ms）
            <input
              type="number"
              placeholder="短按"
              min="16"
              max="2000"
              value={g.hold_ms ?? ''}
              onChange={(e) =>
                set(
                  g.kind === 'key' && !e.target.value
                    ? { ...g, hold_ms: undefined, with_keys: undefined }
                    : { ...g, hold_ms: Number(e.target.value) },
                )
              }
            />
          </label>
        )}
        {g.kind === 'key' && g.hold_ms && (
          <label className="across">
            同时按下（空格分隔）
            <input
              value={g.with_keys?.join(' ') ?? ''}
              onChange={(e) =>
                set({ ...g, with_keys: e.target.value ? e.target.value.split(' ') : undefined })
              }
            />
          </label>
        )}
        {'point' in g && point('point', g.point)}
        {g.kind === 'drag' && point('drag_to', g.drag_to)}
      </div>
      <label>
        <span className="row">
          <Flag />
          问题标记
        </span>
        <input
          maxLength={320}
          placeholder="例如：这里应该加分，却出现了失败画面"
          value={action.note ?? ''}
          onChange={(e) => update({ ...action, note: e.target.value })}
        />
      </label>
      <label>
        这一步应当发生什么
        <select
          value={c?.kind ?? 'none'}
          onChange={(e) =>
            update({
              ...action,
              check:
                e.target.value === 'state'
                  ? { kind: 'state', field: '', value: '' }
                  : e.target.value === 'text'
                    ? { kind: 'text', selector: '#result', includes: '' }
                    : undefined,
            })
          }
        >
          <option value="none">只观察</option>
          <option value="state" disabled={!state}>
            状态等于{state ? '' : '（场景未配置状态）'}
          </option>
          <option value="text">可见文字包含</option>
        </select>
      </label>
      {c?.kind === 'state' && (
        <div className="fields">
          <label>
            状态字段
            <input
              placeholder="score"
              maxLength={96}
              value={c.field}
              onChange={(e) => update({ ...action, check: { ...c, field: e.target.value } })}
            />
          </label>
          <label>
            预期值
            <input
              maxLength={320}
              value={String(c.value)}
              onChange={(e) => update({ ...action, check: { ...c, value: parseValue(e.target.value) } })}
            />
          </label>
        </div>
      )}
      {c?.kind === 'text' && (
        <div className="fields">
          <label>
            元素 ID
            <input
              placeholder="#result"
              value={c.selector}
              onChange={(e) => update({ ...action, check: { ...c, selector: e.target.value } })}
            />
          </label>
          <label>
            应含文字
            <input
              maxLength={160}
              value={c.includes}
              onChange={(e) => update({ ...action, check: { ...c, includes: e.target.value } })}
            />
          </label>
        </div>
      )}
      {frame && (
        <section className="observations">
          <strong>上次实测{frame.drift ? ' · 两局不一致' : ''}</strong>
          {frame.text && <p>{frame.text}</p>}
          <div className="row wrap">
            {Object.entries(frame.values).map(([field, value]) => (
              <button
                key={field}
                title="将这个读数设为检查目标"
                className="subtle"
                onClick={() => update({ ...action, check: { kind: 'state', field, value } })}
              >
                {field} = {JSON.stringify(value)}
              </button>
            ))}
          </div>
          {!frame.text && !Object.keys(frame.values).length && (
            <small>没有可用的状态读数，可以检查可见文字。</small>
          )}
        </section>
      )}
    </section>
  )
}
