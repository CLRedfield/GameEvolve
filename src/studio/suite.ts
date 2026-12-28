import { Browser } from '../browser/browser.js'
import type { Channel, Scenario, ReplayOptions } from '../browser/contracts.js'
import type { Project } from '../core/contracts.js'
import { validateCriteria, type Criteria } from '../core/criteria.js'
import { evaluate, verifyRepeat } from '../core/review.js'
import { replayContract } from '../agent/production.js'

export type TestSite = {
  site: string
  temp: string
  signal: AbortSignal
  channel: Channel
  observe?: ReplayOptions['observe']
  /** Extra checks approved for this exact snapshot, never an edit grant. */
  agreement?: Criteria
}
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
    // No recordings written to disk. Only explicit observers can request
    // a frame in memory. Each run gets a fresh browser context.
    return await use((scene, until) =>
      browser.replay(site, scene, temp, {
        next: async () => undefined,
        speculative: true,
        until,
        observe: settings.observe,
      }),
    )
  } finally {
    await browser.close()
  }
}

export async function doubleCheck(settings: TestSite, project: Project) {
  const criteria = replayContract(project, settings.agreement)
  if (criteria) validateCriteria(criteria, project)
  return playSet(settings, async (play) => {
    const pass = async () => {
      const captures = []
      for (const s of project.scenarios) captures.push(await play(s))
      return evaluate(project, captures, undefined, criteria)
    }
    const first = await pass(),
      second = await pass()
    const errors = [...new Set([...first.errors, ...verifyRepeat(first, second)])]
    return {
      first,
      second,
      criteria,
      errors,
      ok: !errors.length && !first.issues.length && !second.issues.length,
    }
  })
}
