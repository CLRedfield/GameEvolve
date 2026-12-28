import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, realpath, rmdir, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { chromium, type Browser as Chromium, type BrowserContext, type Page, type Video } from 'playwright'
import {
  buttonSelector,
  DiscoverySchema,
  emptyCapture,
  FrameSchema,
  InteractionSchema,
  WorldSchema,
  type Capture,
  type Channel,
  type Discovery,
  type Frame,
  type Interaction,
  type ReplayOptions,
  type Scenario,
  type Step,
  type View,
} from './contracts.js'
import { signalNames } from '../core/signals.js'
import { install } from './dom.js'
import { unsafe, entrance, transition } from '../adapters/explore.js'
import { offline } from './site.js'

const elapsed = (start: number) => Math.round(performance.now() - start)

/** User-requested playtesting, in a fresh profile with the same offline routing
 * as replay. No port, shared cookies, persistent save data, or external links. */
async function seedReplay(context: BrowserContext, seed?: string) {
  if (!seed) return
  await context.addInitScript((token: string) => {
    Object.defineProperty(window, '__GAMEEVOLVE_SEED__', { value: token })
    let state = 2166136261
    for (const ch of token) state = Math.imul(state ^ ch.charCodeAt(0), 16777619)
    Math.random = () => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0
      return state / 4294967296
    }
  }, seed)
}
export async function previewGame(
  root: string,
  view: View,
  channel: Channel,
  headless = false,
  prepare?: (page: Page) => Promise<void>,
) {
  const browser = await chromium.launch({
    channel: channel === 'chromium' ? undefined : channel,
    headless,
    args: ['--disable-background-networking', ...(view.muted ? ['--mute-audio'] : [])],
  })
  try {
    const context = await browser.newContext({
      viewport: headless || prepare ? { width: view.width, height: view.height } : null,
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
      reducedMotion: view.reduced_motion ? 'reduce' : 'no-preference',
    })
    const errors: string[] = []
    await seedReplay(context, view.seed)
    const entry = await offline(context, root, view.path, errors)
    const page = await context.newPage()
    context.on('page', (other) => {
      if (other !== page) void other.close().catch(() => {})
    })
    page.once('close', () => {
      void browser.close().catch(() => {})
    })
    await prepare?.(page)
    await page.goto(entry, { timeout: 12_000 })
    if (errors.length) throw Error(errors[0])
    return { page, close: () => browser.close() }
  } catch (e) {
    await browser.close()
    throw e
  }
}

/** Don't persist raw event handlers or link URLs in the replay report. */
function bindings(interaction: Interaction): Interaction {
  for (const control of interaction.controls) {
    control.key = createHash('sha256').update(control.key).digest('hex')
    if (control.binding) control.binding = createHash('sha256').update(control.binding).digest('hex')
  }
  return interaction
}

// A drag must remain on the same canvas. Validate the full path before
// pressing, then check the hit target again while it moves (overlays can open).
async function drag(page: Page, from: [number, number], to: [number, number], ms: number) {
  const count = Math.min(48, Math.max(2, Math.ceil(ms / 24)))
  const path = Array.from({ length: count + 1 }, (_, n) => ({
    x: from[0] + ((to[0] - from[0]) * n) / count,
    y: from[1] + ((to[1] - from[1]) * n) / count,
  }))
  const canvas = await page.evaluateHandle(([x, y]) => document.elementFromPoint(x, y), from)
  try {
    const check = async (points: typeof path) => {
      const ok = await canvas.evaluate(
        (el, list) =>
          el instanceof HTMLCanvasElement &&
          !el.closest('a,form,[contenteditable],[inert]') &&
          list.every(({ x, y }) => document.elementFromPoint(x, y) === el),
        points,
      )
      if (!ok) throw Error('拖动必须保持在同一块可交互游戏画布内')
    }
    await page.mouse.move(...from)
    await check(path)
    await page.mouse.down()
    try {
      const start = performance.now()
      for (let i = 1; i <= count; i++) {
        const wait = (ms * i) / count - elapsed(start)
        if (wait > 0) await page.waitForTimeout(wait)
        await check([path[i]])
        await page.mouse.move(path[i].x, path[i].y)
      }
    } finally {
      await page.mouse.up()
    }
  } finally {
    await canvas.dispose()
  }
}

// Serialized in the page on each speculative operation. Discovery alone is
// not authority: a menu can replace an element between discovery and replay.
function localInput({
  selector,
  point,
  blocked,
}: {
  selector?: string | null
  point?: number[] | null
  blocked: string
}) {
  const matches = selector ? document.querySelectorAll(selector) : null
  const target = matches
    ? matches.length === 1
      ? matches[0]
      : null
    : point
      ? document.elementFromPoint(point[0], point[1])
      : document.activeElement
  const excluded =
    'form,a,[contenteditable],input,textarea,select,label,[inert],[aria-disabled=true],[disabled],[form],[formaction],[role=link],iframe,object,embed'
  if (!target || target.closest(excluded)) return false
  if (!selector && !point && target === document.body) return true
  const unsafe = new RegExp(blocked, 'i')
  let found = false
  for (let el: Element | null = target; el && el !== document.body; el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue
    const native = el.matches('button,canvas')
    const custom =
      el.matches('div,li,article,span,section') &&
      (typeof el.onclick === 'function' || el.matches('[role=button], [data-action]'))
    if (!native && !custom) continue
    if (el.querySelector(excluded + ', button, [role=button], [data-action]')) return false
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    if (
      unsafe.test(
        [
          el.id,
          el.className,
          el.getAttribute('aria-label'),
          el.getAttribute('data-action'),
          el.getAttribute('title'),
          el.textContent,
        ].join(' '),
      )
    )
      return false
    found = true
  }
  return found
}

async function frame(
  page: Page,
  step: Step,
  state: string | null,
  path: string | undefined,
  start: number,
  errors: string[],
  track: boolean,
): Promise<Frame> {
  if (step.guarded && (step.click || step.point || step.key)) {
    const local = await page.evaluate(localInput, {
      selector: step.click,
      point: step.point,
      blocked: unsafe.source,
    })
    if (!local) throw Error('自动试玩只操作已核实的本地按钮、选项卡片、画布或页面按键')
  }
  const input = step.click
    ? 'click'
    : step.key
      ? 'key'
      : step.drag_to
        ? 'drag'
        : step.point
          ? 'point'
          : undefined
  const input_ms = input ? elapsed(start) : undefined
  if (step.click) await page.locator(step.guarded ? 'css=' + step.click : step.click).click()
  else if (step.key && step.hold_ms) {
    const pressed: string[] = []
    try {
      for (const key of [step.key, ...(step.with_keys ?? [])]) {
        await page.keyboard.down(key)
        pressed.push(key)
      }
      await page.waitForTimeout(step.hold_ms)
    } finally {
      for (const key of pressed.reverse()) await page.keyboard.up(key).catch(() => {})
    }
  } else if (step.key) await page.keyboard.press(step.key)
  else if (step.point && step.drag_to) await drag(page, step.point, step.drag_to, step.hold_ms!)
  else if (step.point) await page.mouse.click(...step.point)
  if (step.wait_for) {
    // A list can render several matching rows at once, with hidden templates
    // before them. Waiting is existential; actual clicks must stay unambiguous.
    await page
      .locator(step.guarded ? 'css=' + step.wait_for : step.wait_for)
      .filter({ visible: true })
      .first()
      .waitFor({ state: 'visible' })
  }
  if (step.delay_ms) await page.waitForTimeout(step.delay_ms)

  const config = { state, probes: step.probes, optionalProbes: step.optionalProbes, track }
  const sample = await page.evaluate((input) => window.__gameEvolveCapture.sample(input), config)
  const snapshot = FrameSchema.parse({
    step: step.id,
    image: path ? basename(path) : '',
    time_ms: elapsed(start),
    ...(input && { input, input_ms }),
    state: sample.state,
    probes: sample.probes,
    world: sample.world,
    ...(track && { interaction: sample.interaction }),
  })
  if (track) {
    if (!snapshot.interaction) throw new Error('缺少操作入口采样')
    bindings(snapshot.interaction)
  }
  if (path) await page.screenshot({ path })
  for (const error of sample.errors) errors.push(`${step.id}：${error}`)
  for (const [alias, fragment] of Object.entries(step.text)) {
    const p = snapshot.probes[alias]
    if (p && !p.text.includes(fragment))
      errors.push(`${step.id}：${alias} 应包含 ${fragment}，实测 ${p.text}`)
  }
  for (const [key, expected] of Object.entries(step.expect)) {
    const value = snapshot.state[key]
    if (!Object.hasOwn(snapshot.state, key) || !isDeepStrictEqual(value, expected)) {
      errors.push(
        `${step.id}：${key} 期望 ${JSON.stringify(expected)}，实测 ${JSON.stringify(value) ?? '缺失'}`,
      )
    }
  }
  return snapshot
}

/** Reuse processes by audio mode, never reuse a game context or its storage. */
export class Browser {
  private readonly launches = new Map<boolean, Promise<Chromium>>()
  private closing?: Promise<void>
  private readonly cancel = () => {
    void this.close()
  }

  constructor(
    private readonly channel: Channel = 'chrome',
    private readonly record = true,
    private readonly signal?: AbortSignal,
    private readonly trackInteractions = false,
  ) {
    signal?.addEventListener('abort', this.cancel, { once: true })
  }

  private async launch(muted: boolean) {
    this.signal?.throwIfAborted()
    if (this.closing) throw new Error('浏览器已关闭')
    let pending = this.launches.get(muted)
    if (!pending) {
      pending = chromium.launch({
        channel: this.channel === 'chromium' ? undefined : this.channel,
        headless: true,
        ignoreDefaultArgs: muted ? [] : ['--mute-audio'],
        args: ['--disable-background-networking'],
      })
      this.launches.set(muted, pending)
    }
    const browser = await pending
    this.signal?.throwIfAborted()
    return browser
  }

  close(): Promise<void> {
    this.signal?.removeEventListener('abort', this.cancel)
    return (this.closing ??= Promise.allSettled(
      Array.from(this.launches.values(), async (pending) => {
        const browser = await pending
        await browser.close()
      }),
    ).then(() => undefined))
  }

  /** Decode in an empty, offline context, not inside an untrusted game page. */
  async illustration(
    image: Buffer,
    rect: { x: number; y: number; width: number; height: number },
  ): Promise<Buffer> {
    const browser = await this.launch(true)
    const context = await browser.newContext({ offline: true, serviceWorkers: 'block' })
    try {
      const page = await context.newPage()
      const base64 = await page.evaluate(
        async ({ source, box }) => {
          const data = Uint8Array.from(atob(source), (char) => char.charCodeAt(0))
          const bitmap = await createImageBitmap(new Blob([data]))
          const x = Math.ceil((bitmap.width * box.x) / 1000)
          const y = Math.ceil((bitmap.height * box.y) / 1000)
          const w = Math.floor((bitmap.width * (box.x + box.width)) / 1000) - x
          const h = Math.floor((bitmap.height * (box.y + box.height)) / 1000) - y
          if (w < 96 || h < 96 || w * h > 8_000_000) throw Error('插画尺寸无效')
          const canvas = document.createElement('canvas')
          canvas.width = w
          canvas.height = h
          canvas.getContext('2d')!.drawImage(bitmap, x, y, w, h, 0, 0, w, h)
          bitmap.close()
          return canvas.toDataURL('image/webp', 0.95).split(',')[1]
        },
        { source: image.toString('base64'), box: rect },
      )
      this.signal?.throwIfAborted()
      return Buffer.from(base64, 'base64')
    } finally {
      await context.close()
    }
  }

  /** Probe the actual browser and encoder, without loading a project. */
  async check(): Promise<void> {
    const browser = await this.launch(true)
    if (!this.record) return
    const root = join(await realpath(tmpdir()), 'codex-' + randomUUID())
    await mkdir(root)
    try {
      const context = await browser.newContext({ offline: true, recordVideo: { dir: root } })
      try {
        await context.newPage()
      } finally {
        await context.close()
      }
      this.signal?.throwIfAborted()
    } finally {
      if ((await realpath(root)) !== root) throw new Error('录制检查目录已变更')
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.webm')) await unlink(join(root, entry.name))
      }
      await rmdir(root)
    }
  }

  private async context(view: View, output: string, record: boolean): Promise<BrowserContext> {
    await mkdir(output, { recursive: true })
    const size = { width: view.width, height: view.height }
    const browser = await this.launch(view.muted)
    return browser.newContext({
      viewport: size,
      reducedMotion: view.reduced_motion ? 'reduce' : 'no-preference',
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
      recordVideo: record ? { dir: output, size } : undefined,
    })
  }

  private async visit(
    root: string,
    view: View,
    output: string,
    result: Discovery | Capture,
    collect: (page: Page, start: number) => Promise<void>,
    record = this.record,
  ) {
    let video: Video | null = null
    const context = await this.context(view, output, record && 'video' in result)
    try {
      context.setDefaultTimeout(5000)
      await seedReplay(context, view.seed)
      const entry = await offline(context, root, view.path, result.errors, result)
      // tsx adds a module-scoped function-name helper. Keep the copy evaluated in the
      // page self-contained without exposing that helper to the site's own scripts.
      await context.addInitScript({
        content: `{ const __name = fn => fn; (${install.toString()})(${JSON.stringify(signalNames)}); }`,
      })
      const page = await context.newPage()
      video = page.video()
      page.on('pageerror', (error) => result.errors.push(`页面异常：${error.message}`))
      const start = performance.now()
      await page.goto(entry)
      await collect(page, start)
    } finally {
      if (!this.closing) await context.close()
      if (video && 'video' in result && !this.signal?.aborted) {
        const path = await video.path()
        if (!path || !(await stat(path)).size) throw new Error('录像文件为空')
        result.video = basename(path)
      }
    }
  }

  // A supplementary probe, never an acceptance replay. Repeat only a verified
  // local route in a fresh offline context. Recheck the live target before
  // each input; close with the pointer down instead of dispatching a click.
  async buttonStates(
    root: string,
    scene: Scenario,
    output: string,
    recorded: Interaction,
    charge: (steps: number) => boolean,
  ): Promise<{ selector: string; images: Buffer[] } | undefined> {
    const candidates = recorded.controls
      .filter(
        (c) =>
          c.ready &&
          !c.dialog &&
          c.width >= 40 &&
          c.height >= 24 &&
          buttonSelector.safeParse(c.hint).success &&
          !unsafe.test(c.hint),
      )
      .sort((a, b) => b.width * b.height - a.width * a.height)
      .slice(0, 12)
    if (!candidates.length || !charge(scene.steps.length)) return
    const result = emptyCapture(scene.id)
    let proof: { selector: string; images: Buffer[] } | undefined
    await this.visit(
      root,
      scene,
      resolve(output),
      result,
      async (page, start) => {
        let current: Interaction | undefined
        for (const step of scene.steps) {
          this.signal?.throwIfAborted()
          const shot = await frame(
            page,
            { ...step, guarded: true },
            scene.state,
            undefined,
            start,
            result.errors,
            true,
          )
          if (result.errors.length) return
          current = shot.interaction
        }
        if (
          !current ||
          !isDeepStrictEqual(
            current.controls.map((c) => c.key).sort(),
            recorded.controls.map((c) => c.key).sort(),
          )
        )
          return
        for (const c of candidates) {
          const selector = c.hint
          if (
            !current.controls.some(
              (d) =>
                d.hint === selector && d.key === c.key && d.binding === c.binding && d.ready && !d.dialog,
            )
          )
            continue
          const safe = () => page.evaluate(localInput, { selector, blocked: unsafe.source })
          if (!(await safe())) continue
          const target = page.locator(selector)
          const states = () =>
            target.evaluate(
              (el) => {
                if (!(el instanceof HTMLButtonElement) || el.disabled || el.form || el.tabIndex < 0) return
                const r = el.getBoundingClientRect()
                const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
                if (
                  !hit ||
                  !el.contains(hit) ||
                  r.left < 0 ||
                  r.top < 0 ||
                  r.right > innerWidth ||
                  r.bottom > innerHeight
                )
                  return
                return {
                  focus: el.matches(':focus'),
                  visibleFocus: el.matches(':focus-visible'),
                  // Quirks-mode pages suppress bare :hover/:active on non-links.
                  hover: el.matches('button:hover'),
                  active: el.matches('button:active'),
                }
              },
              undefined,
              { timeout: 1000 },
            )
          const idle = await states()
          if (!idle || idle.active) continue
          if (idle.hover) await page.mouse.move(0, 0)
          if (idle.focus) await target.blur()
          const box = await target.boundingBox()
          if (!box || box.width * box.height > 350_000) continue
          const x = Math.max(0, Math.floor(box.x - 10)),
            y = Math.max(0, Math.floor(box.y - 10))
          const clip = {
            x,
            y,
            width: Math.min(scene.width, Math.ceil(box.x + box.width + 10)) - x,
            height: Math.min(scene.height, Math.ceil(box.y + box.height + 10)) - y,
          }
          const images: Buffer[] = []
          const capture = async (pose: 'normal' | 'focus' | 'hover' | 'pressed') => {
            await page.waitForTimeout(180)
            this.signal?.throwIfAborted()
            const state = await states()
            if (
              !state ||
              !(await safe()) ||
              state.active !== (pose === 'pressed') ||
              (pose === 'focus' && !state.visibleFocus) ||
              state.hover !== (pose === 'hover' || pose === 'pressed') ||
              (pose !== 'pressed' && state.focus !== (pose === 'focus'))
            )
              return false
            images.push(await page.screenshot({ clip, scale: 'css', timeout: 3000 }))
            return true
          }
          if (!(await capture('normal'))) return
          // A replay usually reaches the screen by mouse. Plain focus() then
          // suppresses the keyboard ring. Ask for visible focus without
          // sending any game keys, and check the pseudo-class before capture.
          await target.evaluate((el) => {
            const options = { preventScroll: true, focusVisible: true }
            if (el instanceof HTMLButtonElement) el.focus(options)
          })
          if (!(await capture('focus'))) return
          await target.blur()
          if (!(await safe())) return
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
          if (!(await capture('hover'))) return
          await page.mouse.down()
          if (await capture('pressed')) proof = { selector, images }
          return
        }
      },
      false,
    )
    return result.errors.length ? undefined : proof
  }

  async inspect(root: string, view: View, output: string): Promise<Discovery> {
    const result: Discovery = {
      title: '',
      controls: [],
      canvases: [],
      state_candidates: [],
      image: null,
      errors: [],
    }
    try {
      await this.visit(root, view, resolve(output), result, async (page) => {
        await page.screenshot({ path: join(output, 'start.png') })
        result.image = 'start.png'
        // Never let page-controlled fields override the local screenshot path or diagnostics.
        const metadata = await page.evaluate(() => window.__gameEvolveCapture.inspect())
        Object.assign(
          result,
          DiscoverySchema.omit({ image: true, errors: true, route: true }).parse(metadata),
        )
      })
    } catch (error) {
      result.errors.push(`页面发现失败：${error}`)
    }
    this.signal?.throwIfAborted()
    return result
  }

  /** Probe a short, offline local-play path in its own disposable context.
   * Never follow links, submit forms, edit values, or silently replace assertions. */
  async explore(root: string, view: View, output: string, discovery: Discovery) {
    const steps: NonNullable<Discovery['route']>['steps'] = []
    const errors: string[] = []
    if (!entrance(discovery.controls, steps)) return
    try {
      await this.visit(root, view, resolve(output), { ...discovery, errors }, async (page) => {
        const inspect = async () =>
          DiscoverySchema.shape.controls.parse(
            await page.evaluate(() => window.__gameEvolveCapture.inspect().controls),
          )
        let controls = await inspect()
        for (let n = 0; n < 5; n++) {
          const item = entrance(controls, steps)
          if (!item) break
          const button = page.locator('css=' + item.selector)
          if ((await button.count()) !== 1) break
          if (!(await page.evaluate(localInput, { selector: item.selector, blocked: unsafe.source }))) break
          await button.click({ timeout: 1500 })
          await page.waitForTimeout(450)
          const next = await inspect()
          const target = transition(controls, next)
          // A unique new control is evidence of a transition, not just focus.
          if (!target) break
          steps.push({ label: item.label, selector: item.selector, target })
          await page.screenshot({ path: join(output, 'explore.png') })
          controls = next
        }
      })
      if (steps.length && !errors.length) discovery.route = { steps, image: 'explore.png' }
    } catch {
      // A speculative route must not turn an otherwise valid baseline into a failure.
    }
    this.signal?.throwIfAborted()
  }

  async replay(root: string, scenario: Scenario, output: string, options?: ReplayOptions): Promise<Capture> {
    const result = emptyCapture(scenario.id)
    let phase = '启动'
    let start = performance.now()
    try {
      await this.visit(
        root,
        scenario,
        resolve(output),
        result,
        async (page, navigation) => {
          start = navigation
          // Custom scenarios may start with an action which removes the opening menu.
          const first = scenario.steps[0]
          if (first.click || first.key || first.point) {
            result.opening = WorldSchema.parse(await page.evaluate(() => window.__gameEvolveCapture.world()))
          }
          if (this.trackInteractions && (first.click || first.key || first.point)) {
            const initial = await page.evaluate(() => window.__gameEvolveCapture.interaction())
            result.initial = bindings(InteractionSchema.parse(initial))
          }
          const steps = [...scenario.steps]
          for (const [index, step] of steps.entries()) {
            phase = step.id
            this.signal?.throwIfAborted()
            const path = options?.next ? undefined : join(output, String(index + 1).padStart(2, '0') + '.png')
            result.frames.push(
              await frame(page, step, scenario.state, path, start, result.errors, this.trackInteractions),
            )
            if (options?.observe) await options.observe(result, () => page.screenshot())
            options?.captured?.(scenario.id, step.id)
            if (options?.speculative && options.until?.(result.frames.at(-1)!)) break
            if (options?.next && index + 1 === steps.length && !result.errors.length) {
              const next = await options.next(result)
              if (next && steps.length < 16) steps.push(next)
            }
          }
          phase = '结束录制'
          const timing = await page.evaluate(() => window.__gameEvolveCapture.timing())
          result.timing_ms = timing.timing_ms
          result.timing_samples = timing.timing_samples
          result.timing_span_ms = timing.timing_span_ms
        },
        this.record && !options?.speculative,
      )
    } catch (error) {
      result.errors.push(`${phase}：${error}`)
    }
    this.signal?.throwIfAborted()
    result.duration_ms = elapsed(start)
    return result
  }
}
