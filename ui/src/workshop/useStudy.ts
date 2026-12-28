import { useEffect, useState, useRef } from 'react'
import { api, message } from '../common.js'

// Native dialogs preserve their scroll position across content changes.
// Bring the active workbench page back into view after submit/stop/open.
export function useDeskHead(page: string) {
  const head = useRef<HTMLDivElement>(null)
  useEffect(() => {
    head.current?.closest('dialog')?.scrollTo({ top: 0 })
  }, [page])
  return head
}

// The host owns the browser lease. Never leave a read-only run working in the
// background when its view closes; retain the last complete measurement.
export function useStudy(id: string) {
  const pending = useRef(false)
  const [busy, work] = useState(false)
  const [error, fail] = useState('')
  const [elapsed, tick] = useState(0)
  const stop = () => api.cancelStudy(id).catch((e) => fail(message(e)))
  useEffect(
    () => () => {
      if (pending.current) void api.cancelStudy(id).catch(() => {})
    },
    [id],
  )
  async function run<T>(task: () => Promise<T>, complete: (report: T) => void) {
    if (pending.current) return
    pending.current = true
    work(true)
    fail('')
    tick(0)
    const since = Date.now()
    const timer = setInterval(() => tick(Math.floor((Date.now() - since) / 1000)), 1000)
    try {
      complete(await task())
    } catch (e) {
      fail(message(e))
    } finally {
      clearInterval(timer)
      pending.current = false
      work(false)
    }
  }
  return { busy, error, elapsed, run, stop }
}
