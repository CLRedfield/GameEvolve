import { isDeepStrictEqual } from 'node:util'
import { Browser } from '../browser/browser.js'
import type { Capture, Channel, Frame, Scenario } from '../browser/contracts.js'
import { fieldName, type TourResult } from './tours.js'

function values(frame: Frame) {
  const output: TourResult['frames'][number]['values'] = Object.create(null)
  for (const [key, value] of Object.entries(frame.state).slice(0, 64)) {
    if (!fieldName.safeParse(key).success) continue
    if (
      typeof value === 'boolean' ||
      typeof value === 'number' ||
      value === null ||
      (typeof value === 'string' && value.length <= 320)
    )
      output[key] = value
  }
  return output
}

export function evaluateTour(view: Scenario, a: Capture, b: Capture): TourResult {
  const errors = [a, b].flatMap((capture, i) => {
    const failures = capture.errors.map((e) => '第 ' + (i + 1) + ' 次 · ' + e.slice(0, 350))
    if (capture.frames.length !== view.steps.length) failures.push('第 ' + (i + 1) + ' 次未完成全部操作。')
    return failures
  })
  const frames = a.frames.map((frame, i) => {
    const other = b.frames[i]
    const step = view.steps[i]
    const alias = Object.keys(step.text)[0]
    const text = frame.probes[alias]?.text
    if (!other || frame.step !== step.id || other.step !== step.id)
      errors.push(step.id + ' 未能在两次回放中对齐。')
    if (alias && (!frame.probes[alias]?.visible || !other?.probes[alias]?.visible))
      errors.push(step.id + ' 缺少可见的文字目标。')
    const drift =
      !!other && (!isDeepStrictEqual(frame.state, other.state) || text !== other.probes[alias]?.text)
    return { step: frame.step, values: values(frame), text: text?.slice(0, 320), drift }
  })
  const last = view.steps.at(-1)!
  const asserted = Object.keys(last.expect).length + Object.keys(last.text).length > 0
  const status = errors.length
    ? 'failed'
    : frames.some((f) => f.drift)
      ? 'drift'
      : !asserted
        ? 'observed'
        : 'passed'
  return { status, errors: [...new Set(errors)].slice(0, 16), frames }
}

export async function verifyTour(
  site: string,
  temp: string,
  view: Scenario,
  channel: Channel,
  signal: AbortSignal,
) {
  const browser = new Browser(channel, false, signal)
  try {
    // No screenshots or movies for drafts: each pass samples state directly in
    // a new, isolated browser context. Promotion runs full evidence capture.
    const repeat = () => browser.replay(site, view, temp, { next: async () => undefined, speculative: true })
    return evaluateTour(view, await repeat(), await repeat())
  } finally {
    await browser.close()
  }
}
