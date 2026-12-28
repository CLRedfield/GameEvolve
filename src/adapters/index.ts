import { Browser, type Scenario, type Capture, type Discovery, type View } from '../browser/index.js'
import type { Options } from '../core/contracts.js'
import type { Workspace } from '../core/workspace.js'
import { Unity } from './unity.js'
import { join } from 'node:path'
import type { ReplayOptions } from '../browser/contracts.js'

// Both engines provide the same observable evidence. Batch execution and
// illustration extraction are capabilities, not conditions in the planner.
export interface GameAdapter {
  inspect(root: string, view: View, output: string): Promise<Discovery>
  explore(root: string, view: View, output: string, discovery: Discovery): Promise<void>
  replay(root: string, scene: Scenario, output: string, options?: ReplayOptions): Promise<Capture>
  buttonStates?: Browser['buttonStates']
  illustration?(image: Buffer, rect: { x: number; y: number; width: number; height: number }): Promise<Buffer>
  close(): Promise<void>
  replayBatch?(root: string, scenes: Scenario[], outputs: string[]): Promise<Capture[]>
}
export function adapter(
  ws: Workspace,
  opts: Pick<Options, 'browser'>,
  video: boolean,
  signal: AbortSignal | undefined,
  track: boolean,
  log: (line: string) => void,
): GameAdapter {
  if (ws.info.engine === 'unity') return new Unity(ws, signal, log)
  return new Browser(opts.browser, video, signal, track)
}

export async function replayAll(
  game: Pick<GameAdapter, 'replay' | 'replayBatch'>,
  root: string,
  scenes: Scenario[],
  out: string,
  label: string,
  signal?: AbortSignal,
  options?: {
    concurrent: boolean
    workers?: number
    indices?: number[]
    captured?: ReplayOptions['captured']
  },
) {
  const folders = scenes.map((_, n) => 'evidence/' + label + '/' + (options?.indices?.[n] ?? n) + '/')
  const destinations = folders.map((f) => join(out, f))
  signal?.throwIfAborted()
  const captures: Capture[] = []
  if (game.replayBatch) captures.push(...(await game.replayBatch(root, scenes, destinations)))
  else {
    // Only the Web adapter gives every scene a separate, offline context.
    // Join all contexts before the workspace may be reverted, even on abort.
    const width =
      options?.concurrent && game instanceof Browser ? Math.max(1, Math.min(4, options.workers ?? 2)) : 1
    for (let i = 0; i < scenes.length; i += width) {
      signal?.throwIfAborted()
      const pair = await Promise.allSettled(
        scenes.slice(i, i + width).map((scene, j) =>
          game.replay(root, scene, destinations[i + j], {
            speculative: false,
            captured: options?.captured,
          }),
        ),
      )
      signal?.throwIfAborted()
      for (const result of pair) {
        if (result.status === 'rejected') throw result.reason
        captures.push(result.value)
      }
    }
  }
  for (const [i, capture] of captures.entries()) {
    for (const frame of capture.frames) frame.image = folders[i] + frame.image
    if (capture.video) capture.video = folders[i] + capture.video
  }
  return captures
}
