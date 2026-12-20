import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export async function writeAtomic(path: string, data: string | Uint8Array) {
  const staging = join(dirname(path), '.' + randomUUID() + '.tmp')
  const file = await open(staging, 'wx')
  try {
    try {
      await file.writeFile(data)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(staging, path)
  } catch (error) {
    await unlink(staging).catch(() => {})
    throw error
  }
}

export async function sha256(path: string, signal?: AbortSignal) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal })) digest.update(chunk)
  return digest.digest('hex')
}

// Bound both open handles and live buffers, and drain all workers before cleanup.
export async function batch<T>(
  items: T[],
  fn: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
) {
  let next = 0,
    failed = false
  async function worker() {
    try {
      while (!failed && next < items.length) {
        signal?.throwIfAborted()
        const i = next++
        await fn(items[i], i)
      }
    } catch (e) {
      failed = true
      throw e
    }
  }
  const done = await Promise.allSettled(Array.from({ length: Math.min(6, items.length) }, worker))
  const error = done.find((v) => v.status === 'rejected')
  if (error) throw error.reason
}
