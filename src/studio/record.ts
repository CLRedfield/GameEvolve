import { z } from 'zod'
import { previewGame } from '../browser/browser.js'
import type { Channel, View } from '../browser/contracts.js'
import { gestureSchema, type Action, type Gesture, type Recording } from './tours.js'

const message = z.union([
  z.strictObject({ gesture: gestureSchema }),
  z.enum(['mark', 'skip', 'long', 'overlap', 'end']),
])
type EventData = z.infer<typeof message>

// Injected before the game loads. Read no form values, text content, URLs
// or storage. The page can report gestures, not request host operations.
function listen() {
  if (window !== window.top) return
  const send = (window as unknown as { __geGesture: (data: EventData) => Promise<void> }).__geGesture
  const isInput = (target: EventTarget | null) =>
    !(target instanceof Element) ||
    !!target.closest(
      'input,textarea,select,label,[contenteditable],form,a,[role=link],[role=textbox],iframe,object,embed',
    )
  const keyName = (e: KeyboardEvent) => (e.code === 'Space' ? 'Space' : e.key)
  const duration = (ms: number) => Math.max(16, Math.min(2000, Math.round(ms)))
  let down: { at: number; x: number; y: number; el: Element } | undefined
  let chord: { keys: string[]; at: number } | undefined
  const pressed = new Set<string>()
  const onKey = (e: KeyboardEvent) => {
    if (
      !e.isTrusted ||
      e.repeat ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      e.isComposing ||
      isInput(e.target)
    )
      return
    if (e.key === 'F8' || e.key === 'F9') {
      e.preventDefault()
      e.stopImmediatePropagation()
      void send(e.key === 'F8' ? 'mark' : 'end')
      return
    }
    const k = keyName(e)
    if (!/^(?:Arrow(?:Left|Right|Up|Down)|Space|[a-zA-Z0-9])$/.test(k)) return
    if (!pressed.size) chord = { keys: [k], at: performance.now() }
    else if (chord && chord.keys.length < 3 && performance.now() - chord.at < 120) chord.keys.push(k)
    else {
      chord = undefined
      void send('overlap')
    }
    pressed.add(k)
  }
  window.addEventListener('keydown', onKey, true)
  window.addEventListener(
    'keyup',
    (e) => {
      if (!e.isTrusted || !pressed.delete(keyName(e)) || pressed.size || !chord) return
      const [key, ...others] = chord.keys
      const ms = performance.now() - chord.at
      chord = undefined
      if (ms > 2000) void send('long')
      void send({
        gesture: {
          kind: 'key',
          key,
          ...(others.length || ms >= 160 ? { hold_ms: duration(ms) } : {}),
          ...(others.length ? { with_keys: others } : {}),
        },
      })
    },
    true,
  )
  window.addEventListener('blur', () => {
    if (pressed.size || down) void send('skip')
    chord = undefined
    pressed.clear()
    down = undefined
  })
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (
        !e.isTrusted ||
        !e.isPrimary ||
        e.button !== 0 ||
        isInput(e.target) ||
        !(e.target instanceof Element)
      )
        return
      if (pressed.size) {
        void send('overlap')
        return
      }
      const el = e.target.closest('button,[role=button],[data-action],canvas,[onclick]') || e.target
      down = { el, x: Math.floor(e.clientX), y: Math.floor(e.clientY), at: performance.now() }
    },
    true,
  )
  window.addEventListener(
    'pointercancel',
    () => {
      down = undefined
    },
    true,
  )
  window.addEventListener(
    'pointerup',
    (e) => {
      if (!e.isTrusted || !down || !e.isPrimary || e.button !== 0) return
      const { el, x, y, at } = down
      down = undefined
      const end: [number, number] = [Math.floor(e.clientX), Math.floor(e.clientY)]
      if (Math.hypot(x - end[0], y - end[1]) > 5) {
        if (el.tagName !== 'CANVAS') {
          void send('skip')
          return
        }
        const ms = performance.now() - at
        if (ms > 2000) void send('long')
        void send({ gesture: { kind: 'drag', point: [x, y], drag_to: end, hold_ms: duration(ms) } })
      } else if (
        el.tagName !== 'CANVAS' &&
        /^[a-zA-Z_][\w-]{0,94}$/.test(el.id) &&
        document.querySelectorAll('#' + el.id).length === 1
      ) {
        void send({ gesture: { kind: 'click', click: '#' + el.id } })
      } else void send({ gesture: { kind: 'point', point: [x, y] } })
    },
    true,
  )
}

export class Recorder {
  private data: Recording = { active: true, actions: [], warnings: [] }
  private prior = 0
  private closed?: () => Promise<void>
  private timer?: NodeJS.Timeout
  private resolve!: () => void
  readonly done = new Promise<void>((resolve) => {
    this.resolve = resolve
  })
  get current() {
    return structuredClone(this.data)
  }
  private warn(text: string) {
    if (!this.data.warnings.includes(text)) this.data.warnings.push(text)
  }
  mark() {
    const last = this.data.actions.at(-1)
    if (!last) this.warn('先演示操作，再标记问题。')
    else last.note ||= '这里有问题'
  }
  private push(gesture: Gesture) {
    const now = performance.now()
    const prev = this.data.actions.at(-1)
    if (prev) {
      const hold = 'hold_ms' in gesture ? (gesture.hold_ms ?? 0) : 0
      const delta = Math.round(now - this.prior - hold)
      if (delta > 3000) this.warn('操作间长时间停顿已缩至 3 秒，可在时间线调整。')
      prev.delay = Math.min(3000, Math.max(0, delta))
    }
    this.prior = now
    const action: Action = { gesture, delay: 300 }
    this.data.actions.push(action)
    if (this.data.actions.length >= 48) {
      this.warn('已录满 48 步。')
      void this.stop()
    }
  }
  async open(site: string, view: View, channel: Channel, headless = false) {
    const game = await previewGame(site, view, channel, headless, async (page) => {
      await page.exposeBinding('__geGesture', ({ frame }, raw) => {
        if (frame !== page.mainFrame() || !this.data.active) return
        const event = message.safeParse(raw)
        if (!event.success) {
          this.warn('已忽略不受支持的输入。')
          return
        }
        const e = event.data
        if (typeof e !== 'string') this.push(e.gesture)
        else if (e === 'mark') this.mark()
        else if (e === 'end') void this.stop()
        else if (e === 'long') this.warn('持续操作最多保留 2 秒，请核对结果。')
        else this.warn('跳过了无法表示的拖动或重叠操作，请在回放中核对。')
      })
      await page.addInitScript({ content: '{const __name=fn=>fn;(' + listen.toString() + ')()}' })
    })
    this.closed = game.close
    game.page.once('close', () => void this.stop())
    if (!this.data.active || game.page.isClosed()) {
      await game.close()
      await this.stop()
    } else
      this.timer = setTimeout(() => {
        this.warn('已到 10 分钟录制上限。')
        void this.stop()
      }, 600000)
    return game.page
  }
  async stop() {
    if (this.data.active) {
      this.data.active = false
      clearTimeout(this.timer)
      try {
        await this.closed?.()
      } finally {
        this.resolve()
      }
    }
    await this.done
    return this.current
  }
}
