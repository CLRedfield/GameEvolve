import { Browser } from '../browser/browser.js'
import type { Channel, Scenario, ReplayOptions } from '../browser/contracts.js'
import type { Project } from '../core/contracts.js'
import { evaluate, verifyRepeat } from '../core/review.js'
import { retainedCriteria } from '../agent/production.js'

export type TestSite = { site: string; temp: string; signal: AbortSignal; channel: Channel }
export async function playSet<T>(
  settings: TestSite,
  use: (
    play: (scene: Scenario, until?: ReplayOptions['until']) => ReturnType<Browser['replay']>,
  ) => Promise<T>,
  track = true,
) {
  const { site, temp, signal, channel } = settings
  const browser = new Browser(channel, false, signal, track)
  try {
    // Draw no screenshots or video for local diagnostics. A new context
    // still resets seeds, storage and clock measurements for every run.
    return await use((scene, until) =>
      browser.replay(site, scene, temp, { next: async () => undefined, speculative: true, until }),
    )
  } finally {
    await browser.close()
  }
}

export async function doubleCheck(settings: TestSite, project: Project) {
  const criteria = project.production?.proofs.length ? retainedCriteria(project.production) : undefined
  return playSet(settings, async (play) => {
    const pass = async () => {
      const captures = []
      for (const s of project.scenarios) captures.push(await play(s))
      return evaluate(project, captures, undefined, criteria)
    }
    const first = await pass(),
      second = await pass()
    const errors = [...new Set([...first.errors, ...verifyRepeat(first, second)])]
    return { first, second, errors, ok: !errors.length && !first.issues.length && !second.issues.length }
  })
}
