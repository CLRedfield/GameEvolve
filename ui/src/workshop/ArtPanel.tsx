import { useEffect, useState } from 'react'
import { ArrowLeftRight, ImagePlus, GitBranch } from 'lucide-react'
import type { ArtReview, Asset, Candidate, ImageSample } from '../../../src/studio/assets.js'
import { api, message, type Job } from '../common.js'
import { useDeskHead, useStudy } from './useStudy.js'
import type { StudyProps } from './Cards.js'

export function Swatches({ colors }: { colors: string[] }) {
  return (
    <div className="art-inks">
      {colors.map((c, i) => (
        <span key={i} title={c}>
          <i style={{ backgroundColor: c }} />
          {c}
        </span>
      ))}
    </div>
  )
}
function Figure({ sample, label }: { sample: ImageSample; label: string }) {
  return (
    <figure className="art-figure">
      <figcaption>
        {label} · {sample.width} × {sample.height}
      </figcaption>
      <img src={sample.image} alt={label} />
      <Swatches colors={sample.colors} />
    </figure>
  )
}
function Compared({ report }: { report: ArtReview }) {
  const [index, focus] = useState(0)
  const f = report.frames[index]
  const [mode, zoom] = useState<'both' | 'before' | 'after'>('both')
  const overlap = report.frames.filter((s) => (s.controls ?? 0) > 0.5)
  return (
    <>
      <div className="study-message">
        <strong>{report.allowed ? '两组复测一致 · 请核对画面' : '未满足换图条件'}</strong>
        <p>
          原图与候选图各跑 {report.tested} 条路线两次。稳定加载：{report.routes.join('、') || '未发现'}。
        </p>
        {overlap.length > 0 && (
          <p>
            <strong>请检查重影与遮挡</strong> · {overlap.length}{' '}
            处画面的控件区域有变化。请切换大图，确认背景没有自带界面文字或重复按钮。
          </p>
        )}
        {report.issues.map((issue, i) => (
          <p key={i} className="study-warning">
            {issue}
          </p>
        ))}
      </div>
      {f && (
        <>
          <label>
            对照操作
            <select value={index} onChange={(e) => focus(Number(e.target.value))}>
              {report.frames.map((frame, n) => (
                <option key={n} value={n}>
                  {frame.path} / {frame.step} · 变化 {frame.difference.toFixed(2)}%
                </option>
              ))}
            </select>
          </label>
          <div className="row wrap art-modes">
            {(['both', 'before', 'after'] as const).map((key, i) => (
              <button key={key} aria-pressed={mode === key} onClick={() => zoom(key)}>
                {['并排对照', '原版大图', '换图后大图'][i]}
              </button>
            ))}
          </div>
          <div className={mode === 'both' ? 'art-pair' : 'art-zoom'}>
            {[f.before, f.after].map(
              (src, n) =>
                (mode === 'both' || n === (mode === 'before' ? 0 : 1)) && (
                  <figure className="art-figure" key={n}>
                    <figcaption>
                      {n ? '换图后' : '原版本'} · {f.step}
                    </figcaption>
                    <img src={src} alt={(n ? '换图后' : '换图前') + '实机 · ' + f.path + ' / ' + f.step} />
                  </figure>
                ),
            )}
          </div>
          <small>
            缩略画面变化 {f.difference.toFixed(2)}% · 同版本波动 {f.noise.toFixed(2)}%
            {f.controls !== undefined && ' · 控件区域扣除波动后 ' + f.controls.toFixed(2) + '%'}
            。仅抽样比较，不自动判定审美、动作连贯性和文字可读性。
          </small>
        </>
      )}
    </>
  )
}

export function ArtPanel({
  asset,
  context,
  created,
}: {
  asset: Asset
  context: StudyProps
  created: (job: Job) => void
}) {
  const { job, locked } = context
  const [original, load] = useState<ImageSample>()
  const [candidate, choose] = useState<Candidate>()
  const [report, review] = useState<ArtReview>()
  const [note, explain] = useState('')
  const [busy, work] = useState(false)
  const [error, fail] = useState('')
  const study = useStudy(job.id)
  const head = useDeskHead(study.busy ? 'check' : report ? 'review' : candidate ? 'draft' : 'before')
  useEffect(() => {
    let open = true
    api
      .assetPreview(job.id, asset.name)
      .then((s) => {
        if (open) load(s)
      })
      .catch((e) => {
        if (open) fail(message(e))
      })
    return () => {
      open = false
    }
  }, [job.id, asset.name])
  useEffect(
    () => () => {
      if (candidate) void api.discardArtwork(job.id, candidate.token).catch(() => {})
    },
    [candidate, job.id],
  )
  async function pick() {
    work(true)
    fail('')
    try {
      const next = await api.chooseArtwork(job.id, asset.name)
      if (next) {
        choose(next)
        review(undefined)
        explain('')
      }
    } catch (e) {
      fail(message(e))
    } finally {
      work(false)
    }
  }
  async function save() {
    if (!candidate || !report?.allowed || locked || !note.trim()) return
    work(true)
    fail('')
    try {
      const next = await api.keepArtwork(job.id, candidate.token, note.trim())
      if (next) created(next)
    } catch (e) {
      fail(message(e))
    } finally {
      work(false)
    }
  }
  return (
    <div className="card-edit" ref={head}>
      {original && (
        <div className={candidate ? 'art-pair' : 'art-single'}>
          <Figure label="原图" sample={original} />
          {candidate && <Figure label="候选图" sample={candidate.sample} />}
        </div>
      )}
      {(error || study.error) && (
        <p role="alert" className="study-warning">
          {error || study.error}
        </p>
      )}
      {study.busy ? (
        <div className="study-message row wrap" role="status">
          正在用原图与候选图分别双测…
          <span className="spacer" />
          <button onClick={study.stop}>停止对照 · {study.elapsed} 秒</button>
        </div>
      ) : original && asset.replaceable && !locked ? (
        <div className="row wrap">
          <button className="subtle" onClick={pick} disabled={busy}>
            <ImagePlus />
            {candidate ? '换一张' : '选择替换图'}
          </button>
          {candidate ? (
            <button
              className="subtle"
              disabled={busy}
              onClick={() => {
                review(undefined)
                fail('')
                void study.run(() => api.reviewArtwork(job.id, candidate.token), review)
              }}
            >
              <ArrowLeftRight />
              实机对照换图
            </button>
          ) : (
            <small>同格式、同尺寸 · 静态图不超过 12 MiB</small>
          )}
          {candidate && (
            <button
              className="flat"
              disabled={busy}
              onClick={() => {
                choose(undefined)
                review(undefined)
                fail('')
              }}
            >
              放弃候选
            </button>
          )}
        </div>
      ) : !asset.replaceable ? (
        <small>此资源仅供查阅，不能直接替换。</small>
      ) : null}
      {report && <Compared report={report} />}
      {report?.allowed && candidate && !locked && (
        <>
          <label>
            确认外观与保留理由
            <textarea
              rows={2}
              maxLength={500}
              placeholder="例如：已检查窄屏亮灯和过载，两种状态的提示都清楚。"
              value={note}
              onChange={(e) => explain(e.target.value)}
            />
          </label>
          <div className="row wrap">
            <small>独立分支 · 完整复测 · 仅能导出副本</small>
            <span className="spacer" />
            <button className="primary" disabled={busy || !note.trim()} onClick={save}>
              <GitBranch />
              保留换图并开分支
            </button>
          </div>
        </>
      )}
    </div>
  )
}
