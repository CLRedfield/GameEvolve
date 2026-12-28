import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { freemem } from 'node:os'
import { join } from 'node:path'
import { statfs, writeFile, readFile, rename, unlink } from 'node:fs/promises'
import { plainPath, storage } from './layout.js'
import { Meter, describeUsage, type UsageSummary } from './meter.js'
import { policies, type Policy } from './policy.js'

type Session = {
  origin: string
  policy: Policy
  consume: () => void
  remaining?: () => number
  meter?: Meter
}
export const session = new AsyncLocalStorage<Session>()

// One heavy task across the CLI and desktop. Claim an abandoned lock by
// renaming it first. A live process, including one we cannot query, wins.
export async function acquire(dir: string) {
  const file = plainPath(join(dir, '.worker.lock'))
  const owner = process.pid + ':' + randomUUID()
  const claim = () => writeFile(file, owner, { flag: 'wx' })
  try {
    await claim()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const prev = await readFile(file, 'utf8')
    const pid = Number(prev.split(':')[0])
    let stale = false
    if (Number.isSafeInteger(pid) && pid > 0)
      try {
        process.kill(pid, 0)
      } catch (e) {
        stale = (e as NodeJS.ErrnoException).code === 'ESRCH'
      }
    if (!stale) throw Error('桌面或命令行已有任务在运行，请稍后重试。')
    const tomb = file + '.' + prev.split(':')[0] + '.stale'
    if ((await readFile(file, 'utf8')) !== prev) throw Error('任务状态已变化，请重试')
    await rename(file, tomb)
    await unlink(tomb)
    await claim()
  }
  return async () => {
    if ((await readFile(file, 'utf8')) === owner) await unlink(file)
  }
}
export async function available(root: string) {
  const { bavail, bsize } = await statfs(root)
  return bavail * bsize
}
export async function resources<T>(
  origin: string,
  policy: Policy | undefined,
  signal: AbortSignal,
  log: (msg: string) => void,
  run: (signal: AbortSignal) => Promise<T>,
  observe?: (usage: UsageSummary) => void,
) {
  if (!storage) return run(signal)
  const { root } = storage
  const limits = policies.parse(policy ?? {})
  const release = await acquire(root)
  const local = new AbortController()
  const combined = AbortSignal.any([local.signal, signal])
  const meter = new Meter(limits.maxCalls, observe)
  let low = 0,
    checking = false
  const check = async (initial = false) => {
    if (checking) return
    checking = true
    try {
      if ((await available(root)) < limits.reserveGB * 2 ** 30)
        throw Error('磁盘可用空间不足 ' + limits.reserveGB + ' GiB，已停止任务。')
      low = freemem() < limits.reserveMB * 2 ** 20 ? low + 1 : 0
      if (low >= (initial ? 1 : 3)) throw Error('系统可用内存低于 ' + limits.reserveMB + ' MiB，已停止任务。')
    } finally {
      checking = false
    }
  }
  function stop(error: Error) {
    if (!combined.aborted) {
      log(error.message)
      local.abort(error)
    }
  }
  function consume() {
    combined.throwIfAborted()
    meter.consume()
  }
  let timer: NodeJS.Timeout | undefined
  try {
    await check(true)
    combined.throwIfAborted()
    timer = setInterval(() => void check().catch(stop), 3000)
    timer.unref()
    const result = await session.run(
      { origin, policy: limits, consume, remaining: meter.remaining, meter },
      () => run(combined),
    )
    combined.throwIfAborted()
    return result
  } finally {
    clearInterval(timer)
    await release()
    const summary = meter.snapshot()
    if (summary.calls) log(describeUsage(summary))
  }
}
