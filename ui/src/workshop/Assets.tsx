import { useEffect, useState } from 'react'
import { ScanSearch, FileImage } from 'lucide-react'
import { assetLabels, type Asset, type Catalog, type Trace } from '../../../src/studio/assets.js'
import { api, type Job } from '../common.js'
import { useStudy, useDeskHead } from './useStudy.js'
import { jobLabel, type StudyProps } from './Cards.js'
import './art.css'
import { ArtPanel, Swatches } from './ArtPanel.js'

function bytes(n: number) {
  return n > 1024 * 1024
    ? (n / 1024 / 1024).toFixed(1) + ' MiB'
    : n > 1024
      ? Math.round(n / 1024) + ' KiB'
      : n + ' B'
}
function StyleBook({ data, context }: { data: Catalog; context: StudyProps }) {
  const { style } = data
  const { path, show, close } = context
  const changes = path.filter((j) => j.replacement).reverse()
  return (
    <details className="desk-detail">
      <summary>风格与反馈 · {style.name}</summary>
      <p>{style.brief}</p>
      <Swatches colors={Object.values(style.palette)} />
      {style.rules.map((r, i) => (
        <p key={i}>· {r}</p>
      ))}
      {!!style.refinements.length && <strong>近期风格调整</strong>}
      {style.refinements.map((r, i) => (
        <p key={i}>{r}</p>
      ))}
      {changes.map((j) => (
        <button
          key={j.id}
          className="desk-line"
          onClick={() => {
            close()
            show(j.id)
          }}
        >
          <FileImage />
          <strong>{j.replacement!.path}</strong> · {j.replacement!.note}
        </button>
      ))}
    </details>
  )
}
const visible = (t: Trace | undefined, name: string) => t?.routes.filter((r) => r.reads.includes(name)) ?? []
function Detail({ selected: a, trace }: { selected: Asset; trace?: Trace }) {
  const routes = visible(trace, a.name)
  const intermittent = trace?.routes.filter((r) => r.intermittent.includes(a.name)) ?? []
  return (
    <div className="study-message">
      <strong>{a.name}</strong>
      <p>
        <small>
          {assetLabels[a.kind]} · {bytes(a.bytes)} · {a.digest.slice(0, 12)}
        </small>
      </p>
      <p>
        静态引用 ·{' '}
        {a.references
          ? a.refs.map((r) => r.file + ':' + r.line).join('、') +
            (a.references > a.refs.length ? ' 等 ' + a.references + ' 处' : '')
          : '未找到字面路径'}
      </p>
      <p>
        实机加载 ·{' '}
        {!trace
          ? '尚未追踪'
          : routes.length
            ? routes.map((r) => r.id + (r.stable ? '' : '（回放不稳定）')).join('、')
            : '没有稳定的加载记录'}
      </p>
      {!!intermittent.length && <p>仅一次加载 · {intermittent.map((r) => r.id).join('、')}</p>}
      <small>加载不代表出现在画面里；没测到也不能证明未使用。</small>
    </div>
  )
}

export function Assets({ context, created }: { context: StudyProps; created: (job: Job) => void }) {
  const { job } = context
  const [data, load] = useState<Catalog>()
  const [trace, record] = useState<Trace>()
  const [kind, filter] = useState('')
  const [name, select] = useState('')
  const [query, search] = useState('')
  const [onlyMissing, toggle] = useState(false)
  const study = useStudy(job.id)
  const top = useDeskHead(study.busy ? 'loading' : 'show')
  const loadIndex = () =>
    study.run(
      () => api.assets(job.id),
      (index) => {
        load(index)
        select(index.assets.find((a) => a.replaceable)?.name ?? index.assets[0]?.name ?? '')
      },
    )
  useEffect(() => {
    void loadIndex()
  }, [job.id])
  const text = query.toLowerCase().trim()
  const results =
    data?.assets.filter(
      (a) =>
        (!kind || a.kind === kind) &&
        (!onlyMissing || !visible(trace, a.name).length) &&
        (!text ||
          a.name.toLowerCase().includes(text) ||
          a.refs.some((r) => r.file.toLowerCase().includes(text))),
    ) ?? []
  const selected = results.find((a) => a.name === name) ?? results[0]
  return (
    <>
      <div ref={top} className="row wrap">
        <div>
          <strong>资源工作室{data ? ' · ' + data.count : ''}</strong>
          <p>
            <small>{jobLabel(job)}</small>
          </p>
        </div>
        <span className="spacer" />
        {study.busy ? (
          <button className="subtle" onClick={study.stop}>
            停止{data ? '追踪' : '索引'} · {study.elapsed} 秒
          </button>
        ) : data ? (
          <button
            className="subtle"
            disabled={!data.assets.length}
            onClick={() =>
              study.run(
                () => api.traceAssets(job.id),
                (r) => {
                  if (r.digest !== data.digest) throw Error('保存点已更改，请重新打开工作台。')
                  record(r)
                },
              )
            }
          >
            <ScanSearch />
            {trace ? '重新追踪' : '追踪实机加载'}
          </button>
        ) : (
          <button className="subtle" onClick={loadIndex}>
            读取索引
          </button>
        )}
      </div>
      {study.error && (
        <p role="alert" className="study-warning">
          {study.error}
        </p>
      )}
      {data && (
        <>
          <StyleBook data={data} context={context} />
          {data.partial && <small>仅列出前 800 项资源；部分路径或大文件未扫描，结果可能不完整。</small>}
          <div className="art-body">
            <div className="card-edit art-nav">
              <input
                type="search"
                aria-label="搜索资源或引用文件"
                placeholder="资源名或引用文件"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              <select aria-label="资源类型" value={kind} onChange={(e) => filter(e.target.value)}>
                <option value="">全部类型 · {results.length}</option>
                {Object.entries(assetLabels).map(([k, label]) => (
                  <option value={k} key={k}>
                    {label} · {data.assets.filter((a) => a.kind === k).length}
                  </option>
                ))}
              </select>
              {trace && (
                <>
                  <small>已追踪 {trace.routes.length} 条路线 · 每条两遍</small>
                  <label className="art-check">
                    <input type="checkbox" checked={onlyMissing} onChange={(e) => toggle(e.target.checked)} />
                    未稳定加载
                  </label>
                </>
              )}
              <div className="art-list">
                {results.map((a) => (
                  <button
                    key={a.name}
                    aria-pressed={a.name === selected?.name}
                    onClick={() => select(a.name)}
                  >
                    <span>{a.name}</span>
                    <small>
                      {a.references} 处引用{trace ? ' · ' + visible(trace, a.name).length + ' 条路线' : ''}
                    </small>
                  </button>
                ))}
              </div>
            </div>
            <div className="card-edit">
              {selected ? (
                <>
                  <Detail selected={selected} trace={trace} />
                  {selected.kind === 'image' && /\.(png|jpe?g|webp)$/i.test(selected.name) && (
                    <ArtPanel key={selected.name} asset={selected} context={context} created={created} />
                  )}
                </>
              ) : (
                <small>
                  {data.count ? '没有匹配的资源。' : '未找到单独的资源文件。内联绘图不计入索引。'}
                </small>
              )}
            </div>
          </div>
        </>
      )}
    </>
  )
}
