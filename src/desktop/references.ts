import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { directory, plainPath } from '../storage/layout.js'
import type { Job } from './shared.js'

// The renderer can submit bounded, re-encoded pixels, never a path or a hash
// of a file to send. Only the main process can reuse an earlier attachment.
const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const referencesSchema = z.array(hash).max(3)
const prefix = 'data:image/jpeg;base64,'
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const limit = 3 * 1024 * 1024

export class ReferenceFiles {
  private dir: string
  constructor(base: string) {
    this.dir = join(base, 'References')
  }
  private file(id: string) {
    return plainPath(join(this.dir, hash.parse(id) + '.jpg'))
  }
  private read(id: string) {
    const file = this.file(id)
    const info = lstatSync(file, { throwIfNoEntry: false })
    if (info?.isFile() && info.nlink === 1 && info.size <= limit) {
      const bytes = readFileSync(file)
      if (digest(bytes) === id) return { bytes, file }
    }
    throw Error('找不到原来的参考图，或图片已变化。请重新附图后发送。')
  }
  preview(job: Job, index: number) {
    const id = job.references?.[index]
    if (!id || !Number.isInteger(index)) throw Error('这条消息里没有这张参考图。')
    return prefix + this.read(id).bytes.toString('base64')
  }
  paths(ids: string[]) {
    return ids.map((id) => this.read(id).file)
  }
  save(images: string[], created: string[]) {
    if (!Array.isArray(images) || images.length > 3) throw Error('每条消息最多附 3 张参考图。')
    directory(this.dir)
    return [
      ...new Set(
        images.map((image) => {
          if (
            typeof image !== 'string' ||
            image.length > (limit * 4) / 3 + prefix.length ||
            !image.startsWith(prefix)
          )
            throw Error('参考图无效或超过 3 MB。')
          const data = image.slice(prefix.length)
          const bytes = Buffer.from(data, 'base64')
          if (
            bytes.toString('base64') !== data ||
            bytes.toString('hex', 0, 3) !== 'ffd8ff' ||
            bytes.toString('hex', bytes.length - 2) !== 'ffd9'
          )
            throw Error('参考图格式无效。')
          const id = digest(bytes)
          const file = this.file(id)
          try {
            writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
            created.push(id)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            this.read(id)
          }
          return id
        }),
      ),
    ]
  }
  release(ids: string[], remaining: Job[]) {
    const used = new Set(remaining.flatMap((job) => job.references ?? []))
    for (const id of new Set(ids)) {
      if (used.has(id)) continue
      try {
        unlinkSync(this.read(id).file)
      } catch {
        // Don't delete changed files or turn an already committed removal into a failed one.
      }
    }
  }
}
