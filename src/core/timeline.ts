import { isDeepStrictEqual } from 'node:util'
import type { Capture, Frame } from '../browser/contracts.js'

type Event = Pick<Frame, 'step' | 'time_ms' | 'input_ms' | 'input'> & { state: Record<string, unknown> }

// This is a sampled upper observation time, not device latency. Never bridge a
// missing observation or attribute another input's effect to this one.
export function responseTime(frames: Event[], index: number, key: string) {
  const start = frames[index]?.input_ms
  const before = frames[index - 1]?.state
  if (start === undefined || !before || !Object.hasOwn(before, key)) return
  for (let i = index; i < frames.length; i++) {
    const f = frames[i]
    if ((i !== index && f.input_ms !== undefined) || f.time_ms < start || !Object.hasOwn(f.state, key)) return
    if (!isDeepStrictEqual(before[key], f.state[key])) return f.time_ms - start
  }
}

export function timeline(frames: Event[]) {
  let anchor: number | undefined
  return frames.map((f, i) => {
    if (f.input_ms !== undefined) anchor = f.input_ms
    const prior = frames[i - 1]?.state
    const fields = prior
      ? Object.keys(f.state).filter(
          (k) => Object.hasOwn(prior, k) && !isDeepStrictEqual(prior[k], f.state[k]),
        )
      : []
    return {
      step: f.step,
      atMs: f.time_ms,
      input: f.input,
      sinceInputMs: anchor !== undefined && f.time_ms >= anchor ? f.time_ms - anchor : undefined,
      changed: fields.slice(0, 12),
    }
  })
}

export function journeyStats(capture: Capture) {
  const series = timeline(capture.frames)
  const changes = series.filter((event) => event.changed.length)
  const inputs = series.filter((event) => event.input)
  return {
    scene: capture.scenario,
    samples: series.length,
    actions: inputs.length,
    changedSamples: changes.length,
    firstObservedChangeMs: changes[0]?.atMs,
    lastSampleMs: series.at(-1)?.atMs,
    controlCounts: capture.frames
      .map((f) => f.interaction?.controls.filter((c) => c.ready).length)
      .slice(0, 16),
  }
}
