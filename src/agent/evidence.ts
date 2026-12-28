import { journeyStats } from '../core/timeline.js'
import { observeStep } from '../core/observation.js'
import { routeScene } from '../adapters/explore.js'
import type { GameAdapter } from '../adapters/index.js'
import { join } from 'node:path'
import type { Capture, Discovery, ReplayOptions, Scenario, View } from '../browser/index.js'
import { ScenarioSchema } from '../browser/index.js'
import type { Project, Evidence } from '../core/contracts.js'
import type { Scene } from './actions.js'
import type { Fact } from './contracts.js'
import type { Sources } from '../core/edits.js'
import { save } from '../core/session.js'

import { rankNotes } from './lessons.js'

export function relevant(knowledge: Fact[], query: string) {
  return rankNotes(knowledge, query, (f) => (f.topic === '偏好' ? 10 : 0), 4400, 12, 3)
}

export function search(files: Sources, query: string) {
  const hits: { file: string; offset: number; fragment: string }[] = []
  for (const [file, content] of Object.entries(files)) {
    const text = content.toLowerCase()
    const needle = query.toLowerCase()
    for (let from = 0; from < text.length; ) {
      const offset = text.indexOf(needle, from)
      if (offset < 0) break
      hits.push({ file, offset, fragment: content.slice(Math.max(0, offset - 90), offset + 220) })
      if (hits.length >= 16) return hits
      from = offset + needle.length
    }
  }
  return hits
}

export function samples(captures: Capture[]) {
  return captures.slice(0, 20).map((c) => ({
    id: c.scenario,
    p95: c.timing_ms,
    activity: journeyStats(c),
    errors: c.errors.slice(0, 3).map((s) => s.slice(0, 300)),
    frames: c.frames.slice(0, 16).map((f, i) => ({
      step: f.step,
      atMs: f.time_ms,
      input: f.input,
      inputMs: f.input_ms,
      changes: observeStep(c, i),
      state: f.state,
      ready: f.interaction?.controls.filter((v) => v.ready).length,
      cutButtons: f.interaction?.controls.some((v) => v.viewport === 'cut')
        ? f.interaction.controls
            .filter((v) => v.viewport === 'cut')
            .slice(0, 8)
            .map((v) => v.hint.slice(0, 100))
        : undefined,
      probes: Object.entries(f.probes).map(([name, p]) => ({
        name,
        text: p.text.slice(0, 140),
        width: p.width,
        height: p.height,
        font: p.font_size,
        visible: p.visible && !p.occluded && !p.clipped,
        ...(p.scrollable && { scrollable: true }),
        ...(p.clipped && { clipped: true }),
        ...(p.occluded && { occluded: true }),
        ...(p.behindDialog && { behindDialog: true }),
      })),
    })),
  }))
}
export function bounded(value: unknown, limit = 6000) {
  const data = JSON.stringify(value)
  return data.length <= limit ? value : data.slice(0, limit) + '…（已截断）'
}

export class Investigator {
  private explored = false
  private count = 0
  private discovery?: Discovery
  readonly routes = new Map<string, Scenario>()
  constructor(
    private browser: GameAdapter,
    private root: string,
    private out: string,
    private view: View,
    private scenes: string[] = [],
  ) {}
  get inspected() {
    return !!this.discovery
  }
  get seen() {
    return this.explored
  }
  invalidate() {
    this.discovery = undefined
    this.explored = false
    this.routes.clear()
  }
  async inspect(explore = false) {
    if (!this.discovery) {
      const info = await this.browser.inspect(this.root, this.view, this.out)
      if (info.errors.length || info.image !== 'start.png') throw Error(info.errors[0] ?? '首屏截图不可用。')
      this.discovery = info
    }
    if (explore && !this.explored) {
      await this.browser.explore(this.root, this.view, this.out, this.discovery)
      if (this.discovery.route) {
        const id = '已探索入口'
        this.routes.set(id, routeScene(this.view, id, this.discovery.route.steps))
      }
      this.explored = true
    }
    await save(join(this.out, 'discovery.json'), this.discovery)
    return this.discovery
  }
  scene(spec: Scene, project: Project, guarded = false, creating = false) {
    const base = spec.base ? project.scenarios.find((s) => s.id === spec.base) : project.scenarios[0]
    if (!base) throw Error('场景入口不存在：' + spec.base)
    if (
      spec.state &&
      spec.state !== '@auto' &&
      !(creating && (spec.state === '@dom' || spec.state === 'render_game_to_text')) &&
      spec.state !== base.state &&
      !((spec.path ?? base.path) === this.view.path && this.discovery?.state_candidates.includes(spec.state))
    )
      throw Error('未核实状态接口：' + spec.state + '，请先 inspect 或使用现有接口。')
    if (spec.path && spec.path !== base.path && !this.scenes.includes(spec.path))
      throw Error('未授权的场景入口')
    const sequence = spec.steps.flatMap(({ samples, ...step }) => [
      step,
      ...(samples ?? []).map((sample) => ({ ...sample, probes: step.probes })),
    ])
    const maxSteps = creating ? 64 : 16
    if (sequence.length > maxSteps || new Set(sequence.map((s) => s.id)).size !== sequence.length)
      throw Error('含追踪采样在内每个场景至多 ' + maxSteps + ' 步，步骤 ID 不得重复。')
    const steps = sequence.map(({ probes = [], delay, ...rest }) => {
      if (new Set(probes.map((p) => p.name)).size !== probes.length) throw Error('探针名不能重复。')
      const selectors = (optional: boolean) =>
        Object.fromEntries(probes.filter((p) => p.optional === optional).map((p) => [p.name, p.selector]))
      return {
        ...rest,
        ...(guarded && { guarded }),
        delay_ms: delay,
        probes: selectors(false),
        optionalProbes: selectors(true),
      }
    })
    return ScenarioSchema.parse({
      ...base,
      id: spec.id,
      path: spec.path ?? base.path,
      seed: spec.seed ?? base.seed,
      width: spec.width ?? base.width,
      height: spec.height ?? base.height,
      state: spec.state ?? base.state,
      steps,
    })
  }
  async play(scene: Scenario, register = true, next?: ReplayOptions['next']) {
    const folder = 'evidence/scout-' + ++this.count + '/'
    const capture = await this.browser.replay(this.root, scene, join(this.out, folder), {
      // Registration concerns route reuse, not recording. Only the
      // separate formal acceptance pass needs video.
      speculative: true,
      next,
    })
    if (capture.errors.length || !capture.frames.length) throw Error(capture.errors[0] ?? '回放没有实测帧。')
    for (const f of capture.frames) if (f.image) f.image = folder + f.image
    if (register) this.routes.set(scene.id, scene)
    return { captures: [capture], issues: [], errors: [], visual: {} } as Evidence
  }
}
