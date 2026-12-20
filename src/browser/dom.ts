import type { Discovery, Frame, Interaction, Probe, Scenario, Step, World } from './contracts.js'

type Snapshot = Pick<Frame, 'state' | 'probes' | 'interaction' | 'world'> & { errors: string[] }
type Sample = Pick<Scenario, 'state'> & Pick<Step, 'probes' | 'optionalProbes'> & { track: boolean }

declare global {
  interface Window {
    __gameEvolveCapture: {
      inspect(): Omit<Discovery, 'image' | 'errors'>
      sample(config: Sample): Snapshot
      world(): World
      interaction(): Interaction
      timing(): { timing_ms: number | null; timing_samples: number; timing_span_ms: number }
    }
  }
}

// Playwright serializes this entire function; no imports or Node globals in the page.
export function install(signalNames: string[]) {
  const intervals: number[] = []
  let last = 0
  function tick(time: number) {
    if (last && time > last) intervals.push(time - last)
    last = time
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)

  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  function composite(colors: string[]) {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, 1, 1)
    for (const color of colors) {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
    }
    const rgb = ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)
    return '#' + Array.from(rgb, (c) => c.toString(16).padStart(2, '0')).join('')
  }

  function probe(selector: string): Probe {
    const el = document.querySelector<HTMLElement>(selector)
    if (!el) throw new Error('没有匹配的元素')
    const rect = el.getBoundingClientRect()
    const { x, y, width, height } = rect
    const style = getComputedStyle(el)
    const backgrounds: string[] = []
    // Measure the viewport of a scrollable list, not the extent of its content.
    // Its children are still tested against visible bounds independently.
    const scrollable =
      el.childElementCount > 0 &&
      !el.matches(controls) &&
      typeof el.onclick !== 'function' &&
      !el.closest('[inert]') &&
      style.pointerEvents !== 'none' &&
      /^(auto|scroll)$/.test(style.overflowY) &&
      el.clientHeight > 0 &&
      el.scrollHeight > el.clientHeight + 1
    let clipped = x < -0.5 || y < -0.5 || rect.right > innerWidth + 0.5 || rect.bottom > innerHeight + 0.5
    for (let node: Element | null = el; node; node = node.parentElement) {
      const s = getComputedStyle(node)
      const b = node.getBoundingClientRect()
      backgrounds.unshift(s.backgroundColor)
      if (s.overflowX !== 'visible') {
        clipped ||=
          node === el
            ? node.scrollWidth > node.clientWidth + 1
            : x < b.left - 0.5 || rect.right > b.right + 0.5
      }
      if (s.overflowY !== 'visible') {
        clipped ||=
          node === el
            ? !scrollable && node.scrollHeight > node.clientHeight + 1
            : y < b.top - 0.5 || rect.bottom > b.bottom + 0.5
      }
    }
    const visible =
      width > 0 && height > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    const hit = document.elementFromPoint(x + width / 2, y + height / 2)
    return {
      x,
      y,
      width,
      height,
      visible,
      clipped,
      ...(scrollable && { scrollable: true as const }),
      text: (el.innerText ?? el.textContent ?? '').trim(),
      color: composite([...backgrounds, style.color]),
      background: composite(backgrounds),
      font_size: parseFloat(style.fontSize),
      occluded: visible && !!hit && !el.contains(hit) && !hit.contains(el),
      ...(visible && hit && readoutBehindDialog(el, hit) && { behindDialog: true as const }),
    }
  }

  function selectorFor(el: Element) {
    const parts: string[] = []
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (node.id) {
        const id = '#' + CSS.escape(node.id)
        if (document.querySelectorAll(id).length === 1) return [id, ...parts].join('>')
      }
      const tag = node.localName
      const siblings = Array.from(node.parentElement?.children ?? []).filter((s) => s.localName === tag)
      parts.unshift(siblings.length < 2 ? tag : tag + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')')
      if (document.querySelectorAll(parts.join('>')).length === 1) break
    }
    return parts.join('>')
  }

  const controls =
    'button, a[href], input, select, textarea, summary, [role=button], [data-action], [onclick]'
  // DOM0 handlers assigned by the game after load are not [onclick] attributes.
  // Look at bindings, not styling (a pointer cursor is also common on decorations).
  const clickable = controls + ', div, span, li, article, section'
  function* visible(selector: string) {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (selector === clickable && !el.matches(controls) && typeof el.onclick !== 'function') continue
      const rect = el.getBoundingClientRect()
      const { x, y, width, height } = rect
      if (
        !width ||
        !height ||
        rect.right <= 0 ||
        rect.bottom <= 0 ||
        x >= innerWidth ||
        y >= innerHeight ||
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
        continue
      yield { el, box: { x, y, width, height } }
    }
  }

  function hitTest(el: HTMLElement, box: { x: number; y: number; width: number; height: number }) {
    const { x, y, width, height } = box
    const disabled = el.matches(':disabled') || !!el.closest('[inert], [aria-disabled=true]')
    // A decorative child can receive the hit on behalf of the control. A sibling overlay cannot.
    const ready =
      !disabled &&
      [
        [0.5, 0.5],
        [0.25, 0.5],
        [0.75, 0.5],
        [0.5, 0.25],
        [0.5, 0.75],
      ].some(([a, b]) => el.contains(document.elementFromPoint(x + width * a, y + height * b)))
    return { ready, disabled }
  }
  function visibleItems(selector: string): Discovery['controls'] {
    const items: Discovery['controls'] = []
    for (const { el, box } of visible(selector)) {
      const input = el as HTMLInputElement
      const caption = el.matches('input, textarea, select') ? '' : el.innerText
      const label =
        el.getAttribute('aria-label') ||
        input.labels?.[0]?.innerText ||
        caption ||
        el.title ||
        input.placeholder ||
        el.localName
      items.push({
        selector: selectorFor(el),
        ready: hitTest(el, box).ready,
        label: label.trim().replace(/\s+/g, ' ').slice(0, 60),
        ...box,
      })
    }
    return items
  }

  // Track an actual click inside the single visible dialog. A page merely
  // adding a class, a timer hiding an overlay or an obscured button never
  // proves that the player could dismiss it.
  const dialogSelector = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], .modal'
  const backdrop = '.modal-bg, .modal-backdrop, .backdrop, [data-backdrop]'

  // A status label may intentionally sit behind a dialog's input shield. Keep
  // the raw occlusion reading; only a later trusted dismissal can explain it.
  function readoutBehindDialog(el: HTMLElement, hit: Element) {
    if (!hit.matches(backdrop) || hit.contains(el) || el.contains(hit)) return false
    const actions = controls + ', [tabindex], [contenteditable], [role=link], [role=tab], label'
    if (!el.innerText.trim() || el.closest(actions) || el.querySelector(actions)) return false
    for (let node: HTMLElement | null = el; node; node = node.parentElement)
      if (
        node.onclick ||
        node.onpointerdown ||
        node.onmousedown ||
        getComputedStyle(node).cursor === 'pointer'
      )
        return false
    const dialogs = Array.from(visible(dialogSelector))
    return dialogs.length === 1 && dialogs[0].el.parentElement === hit
  }

  // A center hit alone can pass with half the button off the screen. Tolerate
  // edge flourishes and don't treat a scrollable strip as a fixed toolbar.
  function buttonBounds(
    el: HTMLElement,
    { x, y, width, height }: Pick<Probe, 'x' | 'y' | 'width' | 'height'>,
  ) {
    const dx = Math.max(-x, x + width - innerWidth)
    const dy = Math.max(-y, y + height - innerHeight)
    let cutX = dx > Math.max(6, width * 0.08)
    let cutY = dy > Math.max(6, height * 0.08)
    if (!cutX && !cutY) return 'fits'
    for (let node = el.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (/^(auto|scroll)$/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1) cutX = false
      if (/^(auto|scroll)$/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) cutY = false
      if (!cutX && !cutY) return
      if (style.position === 'fixed') break
    }
    return 'cut'
  }
  let priorDialog: HTMLElement | undefined
  let clickedDialog = false
  document.addEventListener(
    'click',
    (event) => {
      if (event.isTrusted) clickedDialog = !!priorDialog && event.composedPath().includes(priorDialog)
    },
    true,
  )
  function interaction(): Interaction {
    const dialogs = Array.from(visible(dialogSelector))
    const dialog = dialogs.length === 1 ? dialogs[0].el : undefined
    const dismissed =
      clickedDialog &&
      !dialogs.length &&
      priorDialog &&
      (!priorDialog.isConnected ||
        !priorDialog.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    clickedDialog = false
    priorDialog = dialog
    const targets: Interaction['controls'] = []
    for (const { el, box } of visible(clickable)) {
      const { ready, disabled } = hitTest(el, box)
      let layer: 'inside' | 'blocked' | undefined
      if (dialog?.contains(el)) layer = 'inside'
      else if (dialog && !ready && !disabled) {
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        if (hit && (dialog.contains(hit) || (hit === dialog.parentElement && hit.matches(backdrop))))
          layer = 'blocked'
      }
      const role =
        el.getAttribute('role') || (el.localName === 'input' ? (el as HTMLInputElement).type : el.localName)
      // Deliberately ignore text, classes, ancestry and sibling order. Anonymous controls
      // with the same binding are a multiset; only replay can assert their game outcome.
      const identity = [
        role,
        el.id || el.getAttribute('name'),
        el.getAttribute('data-action'),
        el.getAttribute('href'),
      ]
      const handler =
        el.getAttribute('onclick')?.trim().replace(/;$/, '') ??
        (typeof el.onclick === 'function' ? Function.prototype.toString.call(el.onclick) : null)
      const key = JSON.stringify([...identity, handler, disabled])
      const binding = el.id ? JSON.stringify([...identity, disabled]) : undefined
      targets.push({
        ...box,
        key,
        binding,
        ...(layer && { dialog: layer }),
        ...(ready &&
          !dialog &&
          el.id &&
          el instanceof HTMLButtonElement && { viewport: buttonBounds(el, box) }),
        hint: el.id ? '#' + el.id : role + ' ' + (targets.length + 1),
        ready,
      })
    }
    const regions: Interaction['regions'] = []
    // Ignore tiny decorations and cap the geometry sample independently of the control inventory.
    for (const { box } of visible(
      'main, header, footer, nav, section, article, aside, dialog, form, h1, h2, img, svg, [role=dialog], div, p',
    )) {
      if (box.width * box.height < innerWidth * innerHeight * 0.012) continue
      regions.push(box)
      if (regions.length === 128) break
    }
    return {
      width: innerWidth,
      height: innerHeight,
      ...(dismissed && { dismissedDialog: true as const }),
      opaque: !visible('canvas, iframe, object, embed').next().done,
      controls: targets,
      regions,
    }
  }

  // Collect structure, not document contents, inline handlers, user inputs or links.
  // data-ge-* is an optional public interface for Canvas and custom renderers.
  function world(): World {
    const nodes: World['nodes'] = []
    let scene = '',
      truncated = false,
      scenes = 0
    const markers =
      '[data-ge-scene],[data-ge-component],canvas,[role=dialog],dialog,main,nav,section,button,[role=button],[data-action]'
    let inspected = 0
    for (const { el } of visible(markers)) {
      if (++inspected > 256) {
        truncated = true
        scene = ''
        break
      }
      if (el.closest('form,[contenteditable=true],input,textarea,select')) continue
      const active = el.getAttribute('data-ge-scene')?.trim()
      if (active) {
        scenes++
        scene = active.length <= 120 ? active : ''
      }
      const custom = (el.getAttribute('data-ge-component') ?? '')
        .trim()
        .split(/\s+/)
        .filter((t) => /^[\p{L}_][\p{L}\p{N}_.-]{0,63}$/u.test(t))
      const parts = new Set([el.localName.slice(0, 64), ...custom])
      const role = el.getAttribute('role')
      if (role && /^[a-z-]{1,48}$/i.test(role)) parts.add(role)
      if (parts.size > 8) truncated = true
      if (nodes.length >= 24) {
        truncated = true
        // Reserve room for explicit component markers, even after a long navigation bar.
        if (!active && !custom.length && el.localName !== 'canvas') continue
        const replace = nodes.findLastIndex((n) => n.components.length === 1 && n.components[0] !== 'canvas')
        if (replace === -1) continue
        nodes.splice(replace, 1)
      }
      const path = selectorFor(el)
      if (path.length > 180) {
        truncated = true
        continue
      }
      nodes.push({ path, components: [...parts].slice(0, 8) })
    }
    return { scene: scenes === 1 ? scene : '', nodes, truncated }
  }
  // Only plain own data properties; do not call accessors or traverse arbitrary graphs.
  function publicFields() {
    const values: Record<string, number | boolean> = {}
    const own = (o: object, k: string) => Object.getOwnPropertyDescriptor(o, k)?.value
    const visit = (obj: object, path: string, depth: number) => {
      if (
        obj !== window &&
        (!obj || typeof obj !== 'object' || Object.getPrototypeOf(obj) !== Object.prototype)
      )
        return
      for (const key of signalNames) {
        const value = own(obj, key)
        if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))
          values[path + key] = value
      }
      if (depth)
        for (const child of obj === window ? ['game', 'gameState', 'state', 'player'] : ['state', 'player']) {
          visit(own(obj, child), path + child + '.', depth - 1)
        }
    }
    visit(window, '', 2)
    return Object.fromEntries(Object.entries(values).slice(0, 24))
  }
  function readState(name: string | null) {
    if (name === '@auto') return publicFields()
    if (!name) return {}
    let value: unknown
    if (name === '@dom') {
      const sources = document.querySelectorAll('[data-ge-state]')
      if (sources.length !== 1) throw Error('需要且只能有一个 data-ge-state 状态源')
      value = sources[0].getAttribute('data-ge-state')
    } else value = Reflect.get(window, name).call(window)
    if (typeof value === 'string' && (name === 'render_game_to_text' || name === '@dom')) {
      if (value.length > 65536) throw Error('只读状态超过 64 KiB')
      value = JSON.parse(value)
    }
    if (!value || Object.getPrototypeOf(value) !== Object.prototype)
      throw Error(name + ' 必须同步返回 JSON 对象')
    return value
  }

  const readHook = /^_*(?:(?:get|read)\w*(?:state|snapshot|status|game)|snapshot|gameState)_*$/i
  window.__gameEvolveCapture = {
    inspect() {
      const fields = Object.keys(publicFields())
      return {
        state_fields: fields,
        title: document.title,
        world: world(),
        controls: visibleItems(clickable),
        canvases: visibleItems('canvas'),
        state_candidates: [
          ...(fields.length ? ['@auto'] : []),
          ...(document.querySelectorAll('[data-ge-state]').length === 1 ? ['@dom'] : []),
          ...Object.getOwnPropertyNames(window).filter(
            (name) =>
              (readHook.test(name) || name === 'render_game_to_text') &&
              typeof Object.getOwnPropertyDescriptor(window, name)?.value === 'function',
          ),
        ],
      }
    },
    interaction,
    world,
    sample({ state, probes, optionalProbes, track }) {
      const value = readState(state)
      const measurements: Record<string, Probe> = Object.create(null)
      const errors: string[] = []
      for (const [name, selector] of Object.entries({ ...optionalProbes, ...probes })) {
        try {
          if (!Object.hasOwn(probes, name) && !document.querySelector(selector)) continue
          measurements[name] = probe(selector)
        } catch (error) {
          errors.push(`${name} (${selector}): ${error}`)
        }
      }
      return {
        state: JSON.parse(JSON.stringify(value)),
        world: world(),
        probes: measurements,
        errors,
        interaction: track ? interaction() : undefined,
      }
    },
    timing() {
      const sorted = [...intervals].sort((a, b) => a - b)
      return {
        timing_samples: intervals.length,
        timing_span_ms: intervals.reduce((a, b) => a + b, 0),
        timing_ms:
          intervals.length < 2 ? null : Number(sorted[Math.ceil(sorted.length * 0.95) - 1]!.toFixed(2)),
      }
    },
  }
}
