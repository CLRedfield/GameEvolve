import { join } from 'node:path'
import type { GameAdapter } from '../adapters/index.js'
import type { Scenario, View } from '../browser/contracts.js'
import type { Dependencies, Edit, Evidence, Model, Project } from '../core/contracts.js'
import { measure } from '../core/criteria.js'
import type { Sources } from '../core/edits.js'
import { blindEvidence, verifyRepeat } from '../core/review.js'
import { journeyStats } from '../core/timeline.js'
import type { Workspace } from '../core/workspace.js'
import { imagesFor, sample } from '../pi/review.js'
import type { Action } from './actions.js'
import type { Controller } from './control.js'
import { bounded, Investigator, samples } from './evidence.js'
import type { PlayUsage } from './play-policy.js'
import { Playtester } from './playtest.js'
import type { ProjectSources } from './sources.js'

export type Report = { result: string; data?: unknown; images?: string[] }
type Investigation = Extract<Action, { tool: 'inspect' | 'play' | 'review' }>
type Environment = {
  ws: Workspace
  browser: GameAdapter
  deps: Dependencies & { model: Model }
  deadline: number
}

// Observations belong to a single retained build. Neither speculative drafts
// nor routes from a previous version can provide its review evidence.
export class Fieldwork {
  readonly tester: Playtester
  readonly investigator: Investigator
  private lastEvidence?: Evidence
  constructor(
    private input: Environment,
    private ctl: Controller,
    view: View,
    private sources: ProjectSources,
    spent: PlayUsage,
  ) {
    const { deps, ws, browser } = input
    this.tester = new Playtester(
      ws.info.engine === 'unity',
      {
        update: (value) => this.ctl.playUsage(value),
        trails: () => this.ctl.current.trails ?? [],
        remember: (trail) => this.ctl.remember(trail),
        shouldYield: () => !!this.ctl.current.pauseRequested || !!deps.hasSteering?.(),
        boundary: async () => {
          await this.ctl.boundary()
          deps.signal?.throwIfAborted()
          if (deps.hasSteering?.() || performance.now() >= input.deadline + this.ctl.waitMs)
            throw Error('收到引导或已达时间预算，停止继续试玩。')
        },
        record: (attempt) => {
          this.ctl.attempt(attempt)
          deps.log('目标试玩 · ' + attempt.actions.join(' → ') + ' · ' + attempt.detail)
        },
      },
      { ...spent },
    )
    this.investigator = new Investigator(browser, ws.root, ws.output, view, ws.info.scenes)
  }
  get canReview() {
    return !!this.lastEvidence || this.tester.budget.probes > 0
  }
  invalidate() {
    this.investigator.invalidate()
    this.lastEvidence = undefined
  }
  private previews = 0
  async preview(scene: Scenario, edits: Edit[], rewrite: boolean): Promise<Report> {
    const { ws, browser } = this.input
    const folder = 'evidence/draft-' + ++this.previews + '/'
    const report: Report = { result: '未验收预览' }
    this.tester.probe(false, scene.steps.length)
    await ws.trial(
      edits,
      async (root) => {
        const capture = await browser.replay(root, scene, join(ws.output, folder), { speculative: true })
        for (const frame of capture.frames) if (frame.image) frame.image = folder + frame.image
        report.data = bounded({ errors: capture.errors, samples: samples([capture]) })
        report.images = imagesFor(ws.output, capture.frames.filter((f) => f.image).slice(-2), null)
        return false
      },
      rewrite,
    )
    return report
  }
  async observe(a: Investigation, project: Project, files: Sources): Promise<Report> {
    const { deps, ws } = this.input
    const probe = this.investigator
    switch (a.tool) {
      case 'inspect': {
        if (a.explore && !probe.seen) this.tester.probe(true)
        const first = !probe.inspected
        const info = await probe.inspect(a.explore)
        return {
          result: info.title + ' · 找到 ' + info.controls.length + ' 个控件',
          data: bounded(
            {
              scene: info.world?.scene,
              state_candidates: info.state_candidates,
              state_fields: info.state_fields,
              driverInputs: info.driverInputs,
              unverifiedSourceHints: await this.sources.signals(files),
              route: info.route,
              controlCount: info.controls.length,
              controls: info.controls.slice(0, 24),
              world: info.world,
              canvases: info.canvases,
              title: info.title,
            },
            12000,
          ),
          images: first ? [join(ws.output, 'start.png')] : [],
        }
      }
      case 'play': {
        if (a.challenge) {
          if (a.repeat && a.repeat > 1) throw Error('目标搜索自带复测，不重复消耗目标预算。')
          const { history, verified, evidence, attempts, episodes, recalled } = await this.tester.seek(
            probe,
            a.scene,
            project,
            a.challenge,
          )
          this.lastEvidence = verified ? evidence : undefined
          const proof = evidence?.captures[0]
          const goal = a.challenge
          return {
            result:
              a.scene.id +
              ' · ' +
              (verified ? '目标已复现，可复用' : '未验证目标，不可复用') +
              ' · ' +
              attempts +
              ' 次尝试（含复测） · ' +
              episodes +
              ' 局' +
              (recalled ? ' · 参考历史路线' : ''),
            data: {
              verified,
              attempts,
              episodes,
              recalled,
              // Report actual step identifiers for experiment.reuse, but never
              // send unrelated state fields or intermediate exploration images.
              trace: proof?.frames.map((frame) => {
                const actual = measure(goal, proof, frame)
                return {
                  step: frame.step,
                  actual: typeof actual === 'string' ? actual.slice(0, 120) : actual,
                }
              }),
              history: history.slice(-6).map(({ actions, outcome, detail }) => ({
                actions: actions.map((s) => s.slice(0, 30)),
                outcome,
                detail: detail.slice(0, 100),
              })),
            },
          }
        }
        if (project.scenarios.some((s) => s.id === a.scene.id))
          throw Error('试玩请使用新场景 ID，复用入口用 base。')
        const scene = probe.scene(a.scene, project, true)
        const count = a.repeat ?? 1
        if (count > this.tester.budget.probes) throw Error('重复次数超过剩余定点测量额度。')
        this.lastEvidence = undefined
        probe.routes.delete(scene.id)
        const runs: Evidence[] = []
        for (let i = 0; i < count; i++) {
          await this.ctl.boundary()
          if (deps.hasSteering?.()) throw Error('收到新引导，停止测量。')
          this.tester.probe(false, scene.steps.length)
          runs.push(await probe.play(scene, false))
        }
        const evidence = runs[0]
        const drift = runs.slice(1).flatMap((run) => verifyRepeat(evidence, run))
        if (!drift.length) {
          probe.routes.set(scene.id, scene)
          this.lastEvidence = evidence
        }
        const tracing = a.scene.steps.some((s) => s.samples)
        return {
          result:
            a.scene.id +
            ' · ' +
            count +
            ' 次 × ' +
            scene.steps.length +
            ' 步' +
            (drift.length ? ' · 复测漂移，不可复用' : ''),
          data: bounded({
            samples: samples(evidence.captures),
            runs: runs.flatMap((r) => r.captures.map(journeyStats)),
            drift,
          }),
          images: imagesFor(ws.output, sample(evidence).slice(tracing ? -8 : -1), null),
        }
      }
      case 'review': {
        let ev = this.lastEvidence
        if (!ev || (a.scene && ev.captures[0]?.scenario !== a.scene)) {
          const scene = a.scene
            ? (project.scenarios.find((s) => s.id === a.scene) ?? probe.routes.get(a.scene))
            : project.scenarios[0]
          if (!scene) throw Error('请指定已有场景。')
          this.tester.probe(false, scene.steps.length)
          ev = await probe.play(scene, false)
        }
        const one =
          project.scenarios.find((s) => s.id === ev.captures[0].scenario) ??
          probe.routes.get(ev.captures[0].scenario)
        if (!one) throw Error('已没有当前实测场景，请重新采样。')
        this.tester.review()
        const blind = blindEvidence(ev)
        await deps.model.review({ ...project, scenarios: [one], memory: undefined }, ws.output, blind)
        return {
          result: '已评审 ' + one.id,
          data: bounded({ diagnosis: blind.visual, issues: blind.issues }),
        }
      }
    }
  }
}
