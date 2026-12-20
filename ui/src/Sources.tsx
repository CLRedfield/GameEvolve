import { useState, useEffect } from 'react'
import { FileCode2, Search } from 'lucide-react'
import { api, Dialog, message } from './common.js'

type Scope = { site: string; paths?: string[]; set: (paths?: string[]) => void }
const filters = {
  全部: /./,
  脚本: /\.(m?js|ts|cs)$/i,
  数据: /\.(json|asset|csv|txt)$/i,
  界面: /\.(css|html|svg|unity|prefab|uxml|uss|mat|hlsl|shader)$/i,
}
export function Sources({ site, paths, set }: Scope) {
  const [open, show] = useState(false)
  return (
    <>
      <button
        type="button"
        className="flat sources"
        title={paths?.length ? paths.join('、') : '为玩法、数值或界面调整选择相关文件'}
        onClick={() => show(true)}
      >
        <FileCode2 />
        {paths?.length ? '项目文件 · ' + paths.length : '项目文件'}
      </button>
      {open && <SourceDialog key={site} site={site} paths={paths} set={set} close={() => show(false)} />}
    </>
  )
}

function SourceDialog({ site, paths, set, close }: Scope & { close: () => void }) {
  const [names, load] = useState<string[]>()
  const [error, fail] = useState('')
  const [chosen, select] = useState(() => new Set(paths))
  const [type, filter] = useState<keyof typeof filters>('全部')
  const [query, search] = useState('')
  const [selectedOnly, limit] = useState(false)
  useEffect(() => {
    let cancelled = false
    api
      .sources(site)
      .then((entries) => {
        if (!cancelled) load(entries)
      })
      .catch((e) => {
        if (!cancelled) fail(message(e))
      })
    return () => {
      cancelled = true
    }
  }, [site])
  const match = query.trim().toLowerCase()
  const options = (selectedOnly ? [...chosen] : (names ?? [])).filter(
    (s) => s.toLowerCase().includes(match) && filters[type].test(s),
  )
  return (
    <Dialog title="选择项目文件" close={close}>
      <div className="form source-list">
        <p>
          默认按需搜索 Web 或 Unity
          源码，实验前确定修改范围。手选后只能读取和修改勾选的文件，不会自动扩大范围。{' '}
        </p>
        <label className="row source-search">
          <Search />
          <input
            type="search"
            placeholder="搜索文件名或路径"
            aria-label="搜索项目文件"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <div className="row">
          {Object.keys(filters).map((key) => (
            <button
              key={key}
              className="flat"
              aria-pressed={type === key}
              onClick={() => filter(key as keyof typeof filters)}
            >
              {key}
            </button>
          ))}
          <div className="grow" />
          <label>
            <input type="checkbox" checked={selectedOnly} onChange={(e) => limit(e.target.checked)} />
            只看已选
          </label>
        </div>
        <div className="file-rows">
          {error && !selectedOnly ? (
            <p role="alert">{error}</p>
          ) : !names && !selectedOnly ? (
            <small>正在读取文件列表…</small>
          ) : !options.length ? (
            <small>没有符合条件的文件</small>
          ) : (
            options.map((name) => (
              <label key={name}>
                <input
                  type="checkbox"
                  checked={chosen.has(name)}
                  disabled={chosen.size >= 64 && !chosen.has(name)}
                  onChange={(e) => {
                    const next = new Set(chosen)
                    if (e.target.checked) next.add(name)
                    else next.delete(name)
                    select(next)
                  }}
                />
                <span>{name}</span>
              </label>
            ))
          )}
        </div>
        <div className="row">
          <small>{chosen.size ? '已选 ' + chosen.size + ' / 64' : '未选择 · 自动调查'}</small>
          <div className="grow" />
          <button className="flat" onClick={() => select(new Set())}>
            恢复默认
          </button>
          <button
            className="primary"
            disabled={chosen.size > 64}
            onClick={() => {
              set(chosen.size ? [...chosen] : undefined)
              close()
            }}
          >
            应用
          </button>
        </div>
      </div>
    </Dialog>
  )
}
