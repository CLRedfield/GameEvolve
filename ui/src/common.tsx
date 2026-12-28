import { phaseLabels } from '../../src/studio/producer.js'
import { useEffect, useRef, type ReactNode } from 'react'
import {
  X,
  CirclePause,
  MessageCircleQuestion,
  LoaderCircle,
  CircleCheck,
  CircleAlert,
  CircleStop,
  Clock3,
} from 'lucide-react'
import type { Desktop, Job } from '../../src/desktop/shared.js'
export type { Job, Model, Theme, Result } from '../../src/desktop/shared.js'
export type { Task } from '../../src/engine.js'

declare global {
  interface Window {
    gameevolve: Desktop
  }
}
export const api = window.gameevolve
// Chromium otherwise silently cuts off the end of a pasted requirement.
export const limitPaste =
  (warn: (value: string) => void) => (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (event.clipboardData.files.length) return
    const field = event.currentTarget
    const available = field.maxLength - field.value.length + (field.selectionEnd - field.selectionStart)
    if (event.clipboardData.getData('text/plain').replaceAll('\r\n', '\n').length > available) {
      event.preventDefault()
      warn(
        available > 0
          ? '还可以输入 ' + available + ' 字，这段文字太长了，请分段粘贴。'
          : '输入框已满，未粘贴新内容。请分段发送。',
      )
    }
  }
export const leaf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path
export const title = (job: Job) =>
  (job.producer &&
    '制作 · ' + (job.producer.plan.steps[job.producer.index]?.instruction ?? '独立复测与交付')) ||
  (job.task.chat && job.task.feedback) ||
  job.task.goal ||
  (job.parent && job.task.feedback) ||
  { init: '生成配置', local: '本地检查', pi: '按配置迭代' }[job.task.mode] +
    ' · ' +
    leaf(job.originalSite ?? job.task.site)
export const active = (job?: Job) => job?.status === 'running' || job?.status === 'stopping'
export const nameOf = (job: Job) => {
  if (job.status === 'running') {
    if (job.workflow?.question) return '等待回答'
    if (job.workflow?.paused) return '已暂停'
    if (job.workflow?.pauseRequested) return '准备暂停'
  }
  if (job.producer && !active(job)) return '制作 · ' + phaseLabels[job.producer.phase]
  if (job.workflow?.question && (job.status === 'failed' || job.status === 'stopped')) return '中断 · 待回答'
  if (job.forkRound && job.status === 'partial') return '人工分支'
  if (job.status === 'partial' || job.status === 'passed') {
    if (job.task.mode !== 'init' && !job.task.chat) {
      if (job.task.create) {
        if (job.workflow?.strategy === 'plan' || job.task.strategy === 'plan')
          return job.status === 'passed' ? '已完成策划' : '策划待补充'
        return job.status === 'passed' ? '制作验收通过' : '未完成 · 可继续制作'
      }
      if (job.workflow?.readonly || job.task.strategy === 'plan')
        return job.status === 'partial'
          ? '仅完成部分调查'
          : job.workflow?.strategy === 'plan' || job.task.strategy === 'plan'
            ? '已规划'
            : '已回复'
      if (job.task.mode === 'local' && !job.task.config)
        return job.status === 'passed' ? '已检查' : '需要留意'
      if (job.task.rounds === 0) return '仅评审'
      if (job.delivery?.state === 'applied') return '已采纳到原工程'
      if (job.delivery?.state === 'restored') return '已撤销采纳'
      if (job.delivery?.state === 'applying' || job.delivery?.state === 'restoring') return '待恢复原文件'
      if (job.visualPreview && job.status === 'passed') {
        // A follow-up logic change can inherit an unapplied art preview. It
        // still needs manual delivery, but isn't a new visual comparison.
        if (job.workflow?.guards?.visual === false) return '已复测 · 保留在副本'
        return '已复测 · 待确认画面'
      }
      if (job.changes?.files.length || job.logs.some((l) => /^(保留|采纳)：/.test(l)))
        return job.status === 'passed' ? '已改进并达标' : '已保留改动'
      if (job.logs.some((l) => l.startsWith('备选原型 ·'))) return '有备选原型'
      if (job.logs.some((l) => l.startsWith('撤回：'))) return '全部撤回'
      if (job.status === 'partial') return '还有问题'
      return '通过 · 未改动'
    }
  }
  return {
    running: '运行中',
    stopping: '正在停止',
    stopped: '已停止',
    failed: '未完成',
    passed: job.task.chat ? '已回复' : job.task.mode === 'init' ? '已生成' : '已通过',
    partial: '未完全达标',
  }[job.status]
}
export const message = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method .*?: Error: /, '')
export function Status({ job }: { job: Job }) {
  if (job.status === 'running' && (job.workflow?.paused || job.workflow?.question)) {
    const Icon = job.workflow.question ? MessageCircleQuestion : CirclePause
    return <Icon size={15} aria-label={nameOf(job)} className="status running" />
  }
  if (job.producer && !active(job)) {
    const phase = job.producer.phase
    if (phase === 'blocked')
      return <CircleAlert size={15} className="status failed" aria-label={nameOf(job)} />
    if (phase === 'hold' || phase === 'review')
      return <CirclePause size={15} className="status running" aria-label={nameOf(job)} />
    if (phase === 'cancelled')
      return <CircleStop size={15} className="status stopped" aria-label={nameOf(job)} />
  }
  const Icon = active(job)
    ? LoaderCircle
    : job.status === 'passed'
      ? CircleCheck
      : job.status === 'stopped'
        ? CircleStop
        : job.status === 'failed'
          ? CircleAlert
          : Clock3
  return <Icon size={15} className={'status ' + job.status + (active(job) ? ' spin' : '')} />
}
const mark = new URL('../../resources/mark.svg', import.meta.url).href

export function Mark({ size = 26 }: { size?: number }) {
  return <img width={size} height={size} src={mark} alt="" draggable={false} />
}
export function Dialog({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    el.querySelector<HTMLInputElement>('input[type=search]')?.focus()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="dialog-inner">
        <div className="row dialog-head">
          <h2>{title}</h2>
          <button className="icon" onClick={close} aria-label="关闭">
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
