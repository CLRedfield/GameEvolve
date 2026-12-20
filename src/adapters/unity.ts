import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, relative, dirname, basename } from 'node:path'
import { lstat, mkdir, copyFile, readFile, writeFile, readdir, realpath, rm, rename } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  type View,
  type Discovery,
  type Scenario,
  type Frame,
  type Capture,
  emptyCapture,
  type ReplayOptions,
  type Step,
  ScenarioSchema,
  CaptureSchema,
  WorldSchema,
} from '../browser/index.js'
import { type Workspace, writeAtomic } from '../core/workspace.js'
import { unityLease } from '../storage/unity-cache.js'
import { signalNames, autoSource } from '../core/signals.js'
import { unsafe, entrance, transition, routeScene } from './explore.js'
import { playTest } from './cli.js'

const box = z.object({
  selector: z.string(),
  text: z.string(),
  control: z.boolean(),
  ready: z.boolean(),
  occluded: z.boolean(),
  clipped: z.boolean(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  font: z.number(),
})
const sample = z.object({
  timeMs: z.int().nonnegative().optional(),
  inputMs: z.int().nonnegative().optional(),
  width: z.int().positive(),
  height: z.int().positive(),
  state: z.string().nullish(),
  hasDriver: z.boolean(),
  pressKey: z.boolean(),
  setKey: z.boolean(),
  signals: z
    .array(z.object({ key: z.string().min(1).max(120), value: z.string().max(48).nullish() }))
    .max(24)
    .default([]),
  world: WorldSchema,
  boxes: z.array(box).max(4096),
})
type Sample = z.infer<typeof sample>

async function checkedRead(path: string, limit: number) {
  const meta = await lstat(path)
  if (!meta.isFile() || meta.nlink !== 1 || meta.size > limit || relative(path, await realpath(path)))
    throw Error('Unity 采样文件无效')
  return readFile(path)
}

function measure(data: Sample, scene: Scenario, i: number, image: string, time: number): Frame {
  const { width, height, boxes } = data
  const step = scene.steps[i]
  const state: Record<string, unknown> =
    scene.state === autoSource
      ? Object.fromEntries(
          data.signals.map(({ key, value }) => [
            key,
            z.union([z.number(), z.boolean()]).parse(JSON.parse(value ?? 'null')),
          ]),
        )
      : scene.state
        ? JSON.parse(data.state || 'null')
        : {}
  if (!state || Array.isArray(state) || typeof state !== 'object')
    throw Error('GameEvolveDriver.ReadState 必须返回 JSON 对象')
  for (const [key, expected] of Object.entries(step.expect))
    if (!isDeepStrictEqual(state[key], expected)) throw Error('状态断言不符：' + key)
  const probes: Frame['probes'] = {}
  for (const [name, selector] of Object.entries({ ...step.probes, ...step.optionalProbes })) {
    const found = boxes.find((b) => b.selector === selector)
    if (!found) {
      if (Object.hasOwn(step.probes, name)) throw Error('缺少 UI 对象：' + selector)
      continue
    }
    if (step.text[name] && !found.text.includes(step.text[name])) throw Error('文字断言不符：' + selector)
    const { x, y, width: w, height: h, text, font, clipped, occluded } = found
    probes[name] = {
      x,
      y,
      width: w,
      height: h,
      text,
      font_size: font,
      visible: w > 0 && h > 0,
      clipped,
      occluded,
      color: '',
      background: '',
    }
  }
  const controls = boxes
    .filter((b) => b.control)
    .map(({ selector, x, y, width, height, ready }) => ({
      key: selector,
      hint: selector,
      x,
      y,
      width,
      height,
      ready,
    }))
  return {
    step: step.id,
    world: data.world,
    image,
    time_ms: data.timeMs ?? time,
    ...((step.click || step.key || step.point) &&
      data.inputMs !== undefined && {
        input: step.click ? 'click' : step.key ? 'key' : 'point',
        input_ms: data.inputMs,
      }),
    state,
    probes,
    interaction: { width, height, controls, opaque: !controls.length, regions: [] },
  } as Frame
}

function encode(step: Step) {
  if (step.drag_to) throw Error('画布拖动只适用于 Web 游戏')
  return {
    ...step,
    point: step.point ?? [],
    selectors: Object.values({ ...step.probes, ...step.optionalProbes }),
  }
}

async function readSample(stem: string, scene: Scenario, output?: string, i = 0) {
  const data = sample.parse(JSON.parse((await checkedRead(stem + '.json', 2_000_000)).toString()))
  if (scene.width !== data.width || scene.height !== data.height)
    throw Error('Unity 视口与约定不一致，实际 ' + data.width + '×' + data.height)
  if (!output) return { data, image: '' }
  const bytes = await checkedRead(stem + '.png', 32 * 1024 * 1024)
  if (
    bytes.length < 32 ||
    bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
    bytes.readUInt32BE(16) !== data.width ||
    bytes.readUInt32BE(20) !== data.height
  )
    throw Error('Unity 画面损坏或尺寸与测量不一致')
  const image = String(i + 1).padStart(2, '0') + '.png'
  await writeFile(join(output, image), bytes)
  return { data, image }
}

export class Unity {
  private lease?: Awaited<ReturnType<typeof unityLease>>
  private cacheable = false
  private temp?: string
  private runner = ''
  private first?: Sample
  constructor(
    private ws: Workspace,
    private signal: AbortSignal | undefined,
    private log: (line: string) => void,
  ) {}
  private async initialize(source: string) {
    if (this.runner) return
    this.lease = await unityLease(source, this.ws.info.version!, this.log)
    const dir = this.lease?.working ?? join(await realpath(tmpdir()), 'codex-' + randomUUID())
    if (!this.lease) await mkdir(dir)
    this.temp = dir
    const root = this.lease?.runner ?? join(dir, 'Runner')
    this.log('Unity ' + this.ws.info.version + ' · 准备独立 PlayMode 工程，首次导入可能需要几分钟')
    await this.ws.materialize(source, root)
    const file = join(root, 'Packages', 'manifest.json')
    const manifest = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    const deps = manifest.dependencies
    if (!deps) throw Error('Unity manifest.json 缺少 dependencies')
    const depsRequired = ['screencapture', 'imageconversion', 'jsonserialize', 'audio']
    for (const item of depsRequired) deps['com.unity.modules.' + item] ??= '1.0.0'
    if (!deps['com.unity.test-framework'] && !deps['com.unity.feature.development'])
      throw Error('该项目未声明 Unity Test Framework，需先在项目中启用 PlayMode 测试。')
    await writeAtomic(file, JSON.stringify(manifest))
    const folder = join(root, 'Assets', 'GameEvolveProbe')
    await mkdir(folder)
    const ugui = !!deps['com.unity.ugui']
    await writeFile(
      join(folder, 'GameEvolveProbe.asmdef'),
      JSON.stringify({
        name: 'GameEvolveProbe',
        references: ugui ? ['UnityEngine.UI'] : [],
        optionalUnityReferences: ['TestAssemblies'],
        versionDefines: ugui ? [{ name: 'com.unity.ugui', expression: '1.0.0', define: 'GE_UGUI' }] : [],
      }),
    )
    const resource = 'resources/unity/Replay.cs'
    const built = join(import.meta.dirname, '../../..', resource)
    await copyFile(
      existsSync(built) ? built : join(import.meta.dirname, '../..', resource),
      join(folder, 'Replay.cs'),
    )
    await this.lease?.attach()
    this.runner = root
  }
  private async sync(root: string) {
    // Only the selected text inputs can differ. Keep the expensive import cache across rounds.
    for (const name of this.ws.editable) {
      const next = (await checkedRead(join(root, name), 2_000_000)).toString('utf8')
      const path = join(this.runner, name)
      if ((await checkedRead(path, 2_000_000)).toString('utf8') === next) continue
      if (relative(dirname(path), await realpath(dirname(path)))) throw Error('拒绝链接的 Unity 目录')
      await writeAtomic(path, next)
    }
  }
  // One CLI lifetime per episode. An atomic, numbered request/response
  // exchange lives inside the disposable runner only. Never poll a live editor.
  private async episode(
    dir: string,
    source: Scenario,
    next: NonNullable<ReplayOptions['next']>,
    start: number,
  ) {
    const scene = { ...source, steps: [...source.steps] }
    const capture = emptyCapture(scene.id)
    const cancel = new AbortController()
    const signal = this.signal ? AbortSignal.any([cancel.signal, this.signal]) : cancel.signal
    let ended = false
    const runner = playTest(this.runner, this.ws.info.version!, dir, signal)
      .then(
        () => undefined,
        (error: Error) => error,
      )
      .finally(() => {
        ended = true
      })
    try {
      for (const [i] of scene.steps.entries()) {
        const stem = join(dir, '0-' + i)
        while (!existsSync(stem + '.json')) {
          if (ended) throw (await runner) ?? Error('Unity 未返回完整的采样')
          await delay(i ? 24 : 160, undefined, { signal })
        }
        const { data, image } = await readSample(stem, scene)
        capture.frames.push(measure(data, scene, i, image, Date.now() - start))
        if (i + 1 !== scene.steps.length) continue
        const action = await next(capture)
        signal.throwIfAborted()
        if (action && (!action.guarded || i >= 15)) throw Error('不接受未核实或超出长度的输入')
        await writeAtomic(
          stem + '-next.json',
          JSON.stringify(action ? { step: encode(action) } : { stop: true }),
        )
        if (action) scene.steps.push(action)
      }
      const error = await runner
      if (error) throw error
      capture.duration_ms = Date.now() - start
      return CaptureSchema.parse(capture)
    } finally {
      if (!ended) cancel.abort()
      await runner
    }
  }
  async replayBatch(root: string, scenes: Scenario[], outputs: string[], next?: ReplayOptions['next']) {
    const start = Date.now()
    for (const dest of outputs) await mkdir(dest, { recursive: true })
    try {
      this.signal?.throwIfAborted()
      for (const s of scenes) {
        if (!this.ws.info.scenes.includes(s.path)) throw Error('场景未加入 Unity Build Settings：' + s.path)
        if (s.state && s.state !== 'ReadState' && s.state !== autoSource)
          throw Error('仅支持 GameEvolveDriver.ReadState 或 @auto')
      }
      await this.initialize(root)
      await this.sync(root)
      const dir = join(this.runner, 'GameEvolveCapture')
      await mkdir(dir)
      try {
        const request = scenes.map((s) => ({ ...s, steps: s.steps.map(encode) }))
        await writeFile(
          join(dir, 'request.json'),
          JSON.stringify({ scenes: request, signalNames, blocked: unsafe.source, interactive: !!next }),
        )
        this.log(
          'Unity CLI · PlayMode ' + (next ? '连续探索 ' : '复现 ') + scenes.map((s) => s.id).join('、'),
        )
        this.cacheable = false
        if (next) {
          if (scenes.length !== 1) throw Error('连续操作需要独立的游戏会话')
          const capture = await this.episode(dir, scenes[0], next, start)
          this.cacheable = true
          return [capture]
        }
        await playTest(this.runner, this.ws.info.version!, dir, this.signal)
        this.cacheable = true
        const captures: Capture[] = []
        for (const [n, scene] of scenes.entries()) {
          const frames: Frame[] = []
          const first = scene.steps[0]
          const opening =
            first.click || first.key || first.point
              ? WorldSchema.parse(
                  JSON.parse((await checkedRead(join(dir, n + '-opening.json'), 128000)).toString()),
                )
              : undefined
          for (const [i] of scene.steps.entries()) {
            const stem = join(dir, n + '-' + i)
            const { data, image } = await readSample(stem, scene, outputs[n], i)
            if (!n && !i) this.first = data
            frames.push(measure(data, scene, i, image, Date.now() - start))
          }
          captures.push(
            CaptureSchema.parse({
              scenario: scene.id,
              opening,
              frames,
              duration_ms: Date.now() - start,
              timing_ms: null,
              errors: [],
              video: null,
            }),
          )
        }
        return captures
      } finally {
        await rename(dir, join(this.temp!, 'capture-' + randomUUID()))
      }
    } catch (error) {
      this.signal?.throwIfAborted()
      return scenes.map((s) => ({ ...emptyCapture(s.id), errors: [(error as Error).message] }))
    }
  }
  async replay(root: string, scene: Scenario, output: string, options?: ReplayOptions) {
    return (await this.replayBatch(root, [scene], [output], options?.next))[0]
  }
  async inspect(root: string, view: View, output: string): Promise<Discovery> {
    const scene = ScenarioSchema.parse({ ...view, steps: [{ id: '入口' }] })
    const capture = await this.replay(root, scene, output)
    if (capture.errors.length) throw Error(capture.errors[0])
    await rename(join(output, capture.frames[0].image), join(output, 'start.png'))
    const controls = this.controls()
    return {
      title: basename(view.path, '.unity'),
      world: this.first!.world,
      controls,
      canvases: [],
      image: 'start.png',
      errors: [],
      state_candidates: [
        ...(this.first!.hasDriver ? ['ReadState'] : []),
        ...(this.first!.signals.length ? [autoSource] : []),
      ],
      state_fields: this.first!.signals.map((s) => s.key),
      driverInputs: [
        ...(this.first!.pressKey ? ['PressKey' as const] : []),
        ...(this.first!.setKey ? ['SetKey' as const] : []),
      ],
    }
  }
  private controls() {
    return this.first!.boxes.filter((b) => b.control).map(
      ({ x, y, width, height, text, selector, ready }) => ({
        x,
        y,
        width,
        height,
        label: text || selector,
        selector,
        ready,
      }),
    )
  }
  async explore(root: string, view: View, output: string, d: Discovery) {
    const item = entrance(d.controls, [])
    if (!item) return
    // One speculative launch at most. Failed probes cannot authorize a route.
    const step = { label: item.label, selector: item.selector }
    const folder = join(output, 'evidence', 'scout-0')
    const scene = routeScene(view, '探索入口', [step])
    const capture = await this.replay(root, scene, folder)
    this.signal?.throwIfAborted()
    if (capture.errors.length || !capture.frames.length) return
    const target = transition(d.controls, this.controls())
    if (!target) return
    await rename(join(folder, capture.frames[0].image), join(output, 'explore.png'))
    d.route = { steps: [{ ...step, target }], image: 'explore.png' }
    this.log('Unity · 验证本地入口 ' + item.label + ' → ' + target)
  }
  async close() {
    const dir = this.temp
    if (!dir) return
    if (this.lease) {
      await this.lease.close(this.cacheable && !this.signal?.aborted)
      this.temp = undefined
      return
    }
    // Remove only this invocation's exclusive runner, never a user project or a shared Library.
    if (
      dirname(dir) !== (await realpath(tmpdir())) ||
      !/^codex-[0-9a-f-]{36}$/.test(basename(dir)) ||
      relative(dir, await realpath(dir)) ||
      (await readdir(dir)).some((n) => n !== 'Runner' && !/^capture-[0-9a-f-]{36}$/.test(n))
    )
      throw Error('Unity 临时目录已变化，请检查：' + dir)
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 500 })
    this.temp = undefined
  }
}
