import { isDeepStrictEqual } from 'node:util'
import type { World } from '../browser/contracts.js'

type Observation = { world?: World; state?: Record<string, unknown> }
type Path = { opening?: World; frames: Observation[] }

// Work only from sampled values. In particular never infer state transitions
// from a screenshot diff, animation, changed label, or number of controls.
export function observeStep(c: Path, index: number) {
  const frame = c.frames[index]
  if (!frame?.world) return
  const previous = c.frames[index - 1]
  const from = previous?.world ?? c.opening
  const { world, state } = frame
  const oldPaths = new Set(from?.nodes.map((n) => n.path))
  const newPaths = new Set(world.nodes.map((n) => n.path))
  const fields = state ? Object.keys(state) : []
  let changed: number | undefined
  if (previous?.state && state) {
    const before = previous.state
    changed = [...new Set([...Object.keys(before), ...fields])].filter(
      (key) =>
        !Object.hasOwn(before, key) ||
        !Object.hasOwn(state, key) ||
        !isDeepStrictEqual(before[key], state[key]),
    ).length
  }
  return {
    scene: world.scene,
    previousScene: from?.scene && from.scene !== world.scene ? from.scene : undefined,
    sampled: world.nodes.length,
    truncated: world.truncated || !!from?.truncated,
    components: [...new Set(world.nodes.flatMap((n) => n.components))].slice(0, 16),
    appeared: from
      ? world.nodes
          .filter((n) => !oldPaths.has(n.path))
          .slice(0, 5)
          .map((n) => n.path)
      : [],
    disappeared: from
      ? from.nodes
          .filter((n) => !newPaths.has(n.path))
          .slice(0, 5)
          .map((n) => n.path)
      : [],
    fields: fields.length,
    changed,
  }
}
