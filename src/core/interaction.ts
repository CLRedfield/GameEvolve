import type { Capture, Interaction, Probe } from '../browser/index.js'
import type { Project } from './contracts.js'
import { exercisedControls, type Criteria } from './criteria.js'

function* observations(baseline: Capture[], candidate: Capture[]) {
  for (const [index, scene] of baseline.entries()) {
    const next = candidate[index]
    if (scene.initial) {
      yield {
        index,
        where: scene.scenario + '/首次输入前',
        before: scene.initial,
        after: next?.initial,
        following: scene.frames[0],
        nextFollowing: next?.frames[0],
      }
    }
    for (const [i, frame] of scene.frames.entries()) {
      const other = next?.frames[i]
      yield {
        index,
        where: scene.scenario + '/' + frame.step,
        before: frame.interaction,
        after: other?.interaction,
        following: scene.frames[i + 1],
        nextFollowing: next?.frames[i + 1],
        probes: frame.probes,
        nextProbes: other?.probes,
      }
    }
  }
}

/** Compare action bindings as a multiset, not by rendered label, hierarchy or position. */
export function interactionErrors(
  baseline: Capture[],
  candidate: Capture[],
  project?: Project,
  criteria?: Criteria,
): string[] {
  const errors: string[] = []
  const verified =
    project && criteria?.targets.length
      ? exercisedControls(criteria, project, baseline, candidate)
      : undefined
  for (const { index, where, before, after, following, nextFollowing } of observations(baseline, candidate)) {
    if (!before) continue
    if (!after) {
      errors.push(where + '：缺少操作入口采样')
      continue
    }
    const counts = new Map<string, { total: number; ready: number }>()
    const cut = new Set<string>()
    const identity = ({ key, hint, binding }: Interaction['controls'][number]) =>
      binding && verified?.size && verified.has(JSON.stringify([project!.scenarios[index].path, hint]))
        ? 'tested:' + binding
        : key
    // Fixing click-through is not a loss of functionality. Only restore
    // background bindings if a real, matching close action is the very next
    // recorded step and BOTH versions expose those bindings again afterwards.
    // Explicit probes and ready-count targets still use the actual hit test.
    const restored = new Set<string>()
    if (
      following?.input === 'click' &&
      nextFollowing?.input === 'click' &&
      following.step === nextFollowing.step &&
      following.interaction?.dismissedDialog &&
      nextFollowing.interaction?.dismissedDialog
    ) {
      const blocked = new Set(after.controls.filter((c) => c.dialog === 'blocked').map(identity))
      for (const key of blocked) {
        const old = before.controls.filter((c) => identity(c) === key)
        if (!old.length || old.some((c) => c.dialog === 'inside')) continue
        const ready = (view: Interaction) =>
          view.controls.filter((c) => !c.dialog && c.ready && identity(c) === key).length
        if (ready(following.interaction) >= old.length && ready(nextFollowing.interaction) >= old.length)
          restored.add(key)
      }
    }
    for (const item of after.controls) {
      const key = identity(item)
      if (item.viewport === 'cut') cut.add(key)
      const count = counts.get(key) ?? { total: 0, ready: 0 }
      count.total++
      if (item.ready || (item.dialog === 'blocked' && restored.has(key))) count.ready++
      counts.set(key, count)
    }
    for (const item of before.controls) {
      const { hint, ready } = item
      const count = counts.get(identity(item))
      if (!count || --count.total < 0) errors.push(where + '：操作入口缺失、绑定或禁用状态改变：' + hint)
      else if (ready && --count.ready < 0) errors.push(where + '：操作入口被遮挡或无法点击：' + hint)
      else if (item.viewport === 'fits' && cut.has(identity(item)))
        errors.push(
          where +
            '：按钮虽然能点击，但部分超出画面：' +
            hint +
            '（' +
            after.width +
            '×' +
            after.height +
            '）',
        )
    }
  }
  return errors
}

type Box = Pick<Probe, 'x' | 'y' | 'width' | 'height'>

function moved(a: Box, b: Box, view?: Interaction) {
  const threshold = view ? Math.max(16, Math.min(view.width, view.height) * 0.05) : 24
  const dx = a.x - b.x + (a.width - b.width) / 2
  const dy = a.y - b.y + (a.height - b.height) / 2
  return (
    Math.hypot(dx, dy) >= threshold ||
    Math.abs(a.width - b.width) >= Math.max(16, a.width * 0.25) ||
    Math.abs(a.height - b.height) >= Math.max(16, a.height * 0.25)
  )
}

function recomposed(before: Interaction, after: Interaction) {
  const byKey = new Map<string, Box[]>()
  for (const item of after.controls) {
    const group = byKey.get(item.key) ?? []
    group.push(item)
    byKey.set(item.key, group)
  }
  for (const control of before.controls) {
    const matches = byKey.get(control.key)
    if (matches?.every((item) => moved(control, item, before))) return true
  }
  // Regions have no stable identifiers. Wrapping an existing button or changing
  // DOM order alone should not pass as a new composition.
  const unmatched = (a: Interaction, b: Interaction) => {
    const boxes = [...b.regions, ...b.controls]
    return a.regions.some((x) => boxes.every((y) => moved(x, y, before)))
  }
  return unmatched(before, after) || unmatched(after, before)
}

/** A necessary signal, not a quality score. Opaque renderers cannot be judged by DOM boxes. */
export function layoutChanged(baseline: Capture[], candidate: Capture[]): boolean | undefined {
  let measured = false
  let opaque = false
  for (const { before, after, probes, nextProbes } of observations(baseline, candidate)) {
    if (before && after) {
      opaque ||= before.opaque || after.opaque
      measured ||= before.controls.length > 0 || before.regions.length > 0
      if (recomposed(before, after)) return true
    }
    for (const [name, box] of Object.entries(probes ?? {})) {
      const other = nextProbes?.[name]
      if (!box.visible || !other?.visible) continue
      measured = true
      if (moved(box, other, before)) return true
    }
  }
  return measured && !opaque ? false : undefined
}
