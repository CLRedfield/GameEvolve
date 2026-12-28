import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, FileCode2, Files } from 'lucide-react'
import type { ChangeStats, PatchPreview } from '../../src/core/changes.js'
import { active, api, message, type Job, type Result } from './common.js'
import './changes.css'

function Counts({ added, removed }: Pick<ChangeStats, 'added' | 'removed'>) {
  return (
    <span className="diff-counts" aria-label={'增加 ' + added + ' 行，删除 ' + removed + ' 行'}>
      <span>+{added}</span>
      <span>−{removed}</span>
    </span>
  )
}

function Lines({ file }: { file: PatchPreview['files'][number] }) {
  return (
    <>
      {!!file.rows.length && (
        <div className="diff-code" tabIndex={0} aria-label={file.path + ' 的改动'}>
          <div>
            {file.rows.map(({ kind, old, current, text }, i) => (
              <div key={i} className="diff-row" data-kind={kind}>
                <span>{old}</span>
                <span>{current}</span>
                <span>{kind === '+' || kind === '-' ? kind : ''}</span>
                <code>{text}</code>
              </div>
            ))}
          </div>
        </div>
      )}
      {file.truncated && <small>仅显示部分内容。请点「查看补丁」读取完整差异。</small>}
    </>
  )
}

/** A summary never contains source text. Fetch it only when the user opens a file. */
export function FileList({
  id,
  stats,
  enabled,
  ready,
}: {
  id: string
  stats: Pick<ChangeStats, 'files'>
  enabled: boolean
  ready?: PatchPreview
}) {
  const [selected, select] = useState<string>()
  const [patch, load] = useState(ready)
  const [error, fail] = useState('')
  const requested = enabled && !!selected && !patch
  useEffect(() => {
    if (!requested) return
    let disposed = false
    fail('')
    api.diff(id).then(
      (data) => {
        if (!disposed) load(data)
      },
      (e) => {
        if (!disposed) fail(message(e))
      },
    )
    return () => {
      disposed = true
    }
  }, [id, requested])

  return (
    <div className="diff-files">
      {stats.files.map((file) => {
        const open = enabled && selected === file.path
        const preview =
          open &&
          patch?.files.find(
            (f) => f.path === file.path && f.added === file.added && f.removed === file.removed,
          )
        return (
          <div key={file.path}>
            <button
              className="diff-file"
              disabled={!enabled}
              aria-expanded={open}
              onClick={() => select(open ? undefined : file.path)}
              title={file.path}
            >
              {enabled && <ChevronRight />}
              <FileCode2 />
              <span dir="ltr">{file.path}</span>
              <Counts {...file} />
            </button>
            {open &&
              (preview ? (
                <Lines file={preview} />
              ) : (
                <small>{error || (patch ? '补丁与记录不符，请查看完整补丁。' : '读取差异…')}</small>
              ))}
          </div>
        )
      })}
    </div>
  )
}

export function Changes({ job, result }: { job: Job; result?: Result | null }) {
  const live = active(job)
  const stats = job.changes ?? result?.changes
  const attempts = result?.rounds.filter((r) => r.decision === 'accepted' || r.decision === 'rejected') ?? []
  if (job.task.mode === 'init' || (!stats?.files.length && !attempts.length)) return null
  const rejected = attempts.filter((r) => r.decision === 'rejected')
  const alternatives = rejected.filter((r) => r.prototype).length
  const touched = new Set(attempts.flatMap((r) => r.files)).size
  const count = stats?.files.length
  return (
    <details className="run-changes">
      <summary>
        <Files />
        {stats ? (count ? '本次编辑 ' + count + ' 个文件' : '尚无保留的改动') : '文件改动'}
        {stats && !!count && <Counts {...stats} />}
        {!!attempts.length && (
          <small>
            保留 {attempts.length - rejected.length} 轮
            {alternatives > 0 ? ' · 原型 ' + alternatives + ' 轮' : ''} · 撤回{' '}
            {rejected.length - alternatives} 轮
          </small>
        )}
        <ChevronDown />
      </summary>
      {stats && !!count && (
        <>
          <small>
            保留版相对本次原版的净改动
            {live ? ' · 完成后可展开差异' : !result?.has_patch ? ' · 未找到补丁' : ''}
          </small>
          <FileList key={job.id} id={job.id} stats={stats} enabled={!live && !!result?.has_patch} />
        </>
      )}
      {!count && !attempts.length && (
        <small>{live ? '正在检查，暂未保留修改。' : '保留版与原版一致。'}</small>
      )}
      {!!attempts.length && (
        <div className="diff-history">
          <small>
            尝试 {attempts.length} 轮{touched ? ' · 提案涉及 ' + touched + ' 个文件' : ''} ·
            仅计入实际保留的净改动
          </small>
          {attempts.map((r) => (
            <div key={r.index}>
              <span>第 {r.index} 轮</span>
              <strong data-kept={r.decision === 'accepted'}>
                {r.prototype ? '原型' : r.decision === 'accepted' ? '保留' : '撤回'}
              </strong>
              <div>
                {r.files.join('、')}
                {r.decision === 'rejected' && <small>{r.reason}</small>}
              </div>
            </div>
          ))}
        </div>
      )}
    </details>
  )
}
