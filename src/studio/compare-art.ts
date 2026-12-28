import type { Capture, Interaction } from '../browser/contracts.js'
import { resourceReads } from '../browser/site.js'
import { privateText } from '../adapters/project.js'
import type { Project } from '../core/contracts.js'
import { verifyRepeat } from '../core/review.js'
import { installAsset } from './artwork.js'
import type { ArtReview, ReplacementFile } from './assets.js'
import { doubleCheck, type TestSite } from './suite.js'

export type Thumbnail = { image: string; pixels: Buffer }
type Snap = (png: Buffer) => Thumbnail
type Pair = { path: string; step: string; samples: Thumbnail[]; mask?: Uint8Array }
export const grid = { width: 192, height: 108 }
function controlMask(view?: Interaction) {
  if (!view?.controls.length) return
  const mask = new Uint8Array(grid.width * grid.height)
  const sx = grid.width / view.width,
    sy = grid.height / view.height
  for (const c of view.controls) {
    if (c.dialog === 'blocked') continue
    const left = Math.max(0, Math.floor(c.x * sx)),
      right = Math.min(grid.width, Math.ceil((c.x + c.width) * sx))
    const bottom = Math.min(grid.height, Math.ceil((c.y + c.height) * sy))
    if (right <= left) continue
    for (let row = Math.max(0, Math.floor(c.y * sy)); row < bottom; row++) {
      mask.fill(1, row * grid.width + left, row * grid.width + right)
    }
  }
  return mask.includes(1) ? mask : undefined
}

function sampler(project: Project, name: string, render: Snap) {
  const frames = new Map<string, Pair>()
  const selected = new Map<string, Set<number>>()
  const limit = Math.min(4, Math.max(1, Math.floor(20 / project.scenarios.length)))
  for (const s of project.scenarios) {
    const n = s.steps.length - 1
    const steps = Array.from({ length: limit }, (_, i) =>
      limit === 1 ? n : Math.round((i * n) / (limit - 1)),
    )
    selected.set(s.id, new Set(steps))
  }
  const observe = async (current: Capture, shot: () => Promise<Buffer>) => {
    if (!selected.get(current.scenario)?.has(current.frames.length - 1)) return
    if (!resourceReads.get(current)?.has(name)) return
    const step = current.frames.at(-1)!.step
    const key = JSON.stringify([current.scenario, step])
    const frame = frames.get(key) ?? {
      path: current.scenario,
      step,
      samples: [] as Thumbnail[],
      mask: controlMask(current.frames.at(-1)?.interaction),
    }
    frame.samples.push(render(await shot()))
    frames.set(key, frame)
  }
  return { observe, frames }
}

// Percentage of the downsampled pixels whose RGB changed noticeably.
// Measure natural animation noise from two independent runs of each image.
export function pixelDifference(a: Thumbnail, b: Thumbnail, mask?: Uint8Array) {
  const left = a.pixels,
    right = b.pixels
  if (!left.length || left.length !== right.length || left.length % 4) throw Error('画面对照尺寸不一致。')
  let changed = 0,
    area = 0
  for (let n = 0; n < left.length; n += 4) {
    if (mask && !mask[n / 4]) continue
    area++
    if (
      Math.abs(left[n] - right[n]) +
        Math.abs(left[n + 1] - right[n + 1]) +
        Math.abs(left[n + 2] - right[n + 2]) >=
      36
    )
      changed++
  }
  return area ? (changed * 100) / area : 0
}

export async function reviewAsset(
  settings: TestSite,
  project: Project,
  input: ReplacementFile,
  snap: Snap,
): Promise<ArtReview> {
  const path = input.stamp.path
  const { observe, frames } = sampler(project, path, snap)
  const check = () => doubleCheck({ ...settings, observe }, project)
  const original = await check()
  settings.signal.throwIfAborted()
  await installAsset(settings.site, input)
  const candidate = await check()
  const issues: string[] = []
  for (const [label, study] of [
    ['原图', original],
    ['候选图', candidate],
  ] as const)
    if (!study.ok) {
      const failure = study.errors[0] ?? study.first.issues[0]?.message ?? study.second.issues[0]?.message
      issues.push(
        label +
          '未通过双测：' +
          (!failure || privateText.test(failure) ? '请检查原有条件。' : failure.slice(0, 330)),
      )
    }
  if (original.ok && candidate.ok && verifyRepeat(original.first, candidate.first).length)
    issues.push('换图后同一步的游戏状态、活动场景或检查结果改变。')
  const routes: string[] = []
  for (const [index, s] of project.scenarios.entries()) {
    const loaded = [original.first, original.second, candidate.first, candidate.second].map(
      (e) => resourceReads.get(e.captures[index])?.has(path) ?? false,
    )
    if (loaded.every(Boolean)) routes.push(s.id)
    else if (loaded.some(Boolean)) issues.push(s.id + '：换图前后未能稳定加载这项资源。')
  }
  if (!routes.length) issues.push('所有路线都缺少稳定的加载证据，请先增加覆盖这张图的演示。')
  const comparisons: ArtReview['frames'] = []
  for (const { path, step, samples, mask } of frames.values()) {
    if (samples.length !== 4) continue
    const [a, b, x, y] = samples
    const noise = Math.max(pixelDifference(a, b), pixelDifference(x, y))
    const difference = Math.min(pixelDifference(a, x), pixelDifference(b, y))
    const controls = mask
      ? Math.max(
          0,
          Math.min(pixelDifference(a, x, mask), pixelDifference(b, y, mask)) -
            Math.max(pixelDifference(a, b, mask), pixelDifference(x, y, mask)),
        )
      : undefined
    comparisons.push({ path, step, before: a.image, after: x.image, difference, noise, controls })
  }
  if (!comparisons.some((v) => v.difference > v.noise))
    issues.push('采样画面的变化没有超出重复回放的波动，无法确认可见差异。')
  return { routes, issues, frames: comparisons, tested: project.scenarios.length, allowed: !issues.length }
}
