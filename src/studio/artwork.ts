import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { servedPath } from '../browser/site.js'
import { sha256, writeAtomic } from '../storage/files.js'
import { localName } from '../storage/versions.js'
import type { ReplacementFile } from './assets.js'
export const recipeId = (value: import('../core/contracts.js').Project) =>
  contentId(Buffer.from(JSON.stringify(value)))
export const imageLimit = 12 * 1024 * 1024
export const contentId = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
export const raster = (path: string) => /\.(png|jpe?g|webp)$/i.test(path)
export function replaceable(name: string) {
  return (
    raster(name) &&
    !/^ge-art-[a-f0-9]{64}\.webp$/i.test(posix.basename(name)) &&
    localName.safeParse(name).success
  )
}
// Only a host-approved, already compared same-name replacement can become
// part of the next branch's immutable input. Never overwrite the source.
export async function installAsset(site: string, input: ReplacementFile) {
  const { stamp, data } = input
  if (
    !replaceable(stamp.path) ||
    data.length > imageLimit ||
    contentId(data) !== stamp.after ||
    stamp.before === stamp.after
  )
    throw Error('替换图校验失败。')
  const path = await servedPath(site, stamp.path)
  if ((await sha256(path)) !== stamp.before) throw Error('原图已变化，请重新比对。')
  await writeAtomic(path, data)
}
