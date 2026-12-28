import { useState, useEffect } from 'react'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  CircleAlert,
  FolderOpen,
  LoaderCircle,
  Stethoscope,
} from 'lucide-react'
import { api, message } from '../common.js'
import type { Preferences } from '../../../src/desktop/preferences.js'
import type { Diagnostic, StorageInfo, SystemInfo, Snapshot } from '../../../src/desktop/shared.js'
import type { Item } from './controls.js'

type History = 'sites' | 'jobs'
export type ToolsProps = {
  state: Snapshot
  busy: boolean
  onClear: (kind: History) => void
}
type Props = ToolsProps & {
  draft: Preferences
  report: (msg: string) => void
  replace: (prefs: Preferences) => void
}
function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  const exp = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)))
  return (bytes / Math.pow(1024, exp)).toFixed(1) + [' B', ' KB', ' MB', ' GB'][exp]
}
export function useTools({ state, draft: p, busy, onClear, report, replace }: Props) {
  const [info, about] = useState<SystemInfo>()
  const [nextHome, setNextHome] = useState('')
  const [scan, display] = useState<StorageInfo>()
  const [tests, show] = useState<Diagnostic[]>()
  const [action, pending] = useState('')
  const [project, pickProject] = useState('')
  const projects = [...new Set(state.jobs.flatMap((j) => (j.originalSite ? [j.originalSite] : [])))]
  const [preview, review] = useState<Preferences>()
  useEffect(() => {
    void api
      .info()
      .then(about)
      .catch((e) => report(message(e)))
  }, [])
  useEffect(() => {
    display(undefined)
  }, [state.jobs.length, state.sites.length, busy])
  useEffect(() => {
    show(undefined)
  }, [p.browser, p.video])
  async function perform(id: string, run: () => Promise<void>) {
    if (action) return
    pending(id)
    try {
      await run()
    } catch (e) {
      report(message(e))
    } finally {
      pending('')
    }
  }
  const clear = (kind: History) =>
    perform(kind, async () => {
      if (await api.clearRecent(kind)) {
        onClear(kind)
        report('已清空列表，磁盘文件保持不变。')
      }
    })
  const storage: Item[] = [
    {
      label: '数据目录',
      note: nextHome ? '下次启动使用：' + nextHome : info?.locationSource === 'environment'
        ? '由 GAMEEVOLVE_HOME 指定。' : '切换资料库下次启动生效，原有会话、账号和文件留在原目录。',
      keywords: '输出 保存 工作空间',
      stack: true,
      control: (
        <div className="row wrap path-display">
          <span>{info?.userData ?? '读取中…'}</span>
          <button className="subtle" onClick={() => perform('open', () => api.openData())}>
            <FolderOpen />
            打开目录
          </button>
          {info && info.locationSource !== 'environment' && (
            <button className="subtle" disabled={!!action || busy}
              onClick={() => perform('location', async () => {
                const next = await api.chooseData()
                if (next) setNextHome(next)
              })}>
              切换资料库
            </button>
          )}
        </div>
      ),
    },
    {
      label: '空间和内存',
      stack: true,
      note: scan
        ? '合计 ' +
          size(scan.bytes) +
          ' · 可用磁盘 ' +
          size(scan.available ?? 0) +
          (scan.partial ? ' · 部分目录未统计' : '')
        : '查看各类文件占用的空间、应用内存和系统剩余内存。',
      control: (
        <div>
          {scan && (
            <>
              <p>
                {Object.entries(scan.groups ?? {})
                  .map(([name, bytes]) => name + ' ' + size(bytes))
                  .join(' · ')}
              </p>
              <p>
                桌面进程 {size(scan.appMemory ?? 0)}（不含外部 Unity 和浏览器） · 系统可用{' '}
                {size(scan.freeMemory ?? 0)}
              </p>
            </>
          )}
          <div className="row wrap">
            <button
              className="subtle"
              disabled={!!action}
              onClick={() => perform('scan', async () => display(await api.inspectData()))}
            >
              {action === 'scan' ? <LoaderCircle className="spin" /> : null}
              {scan ? '重新统计' : '统计空间'}
            </button>
          </div>
        </div>
      ),
    },
    {
      label: '整理空间',
      note: '归档旧副本，删除过期的复测附件。原工程、收藏和经验会保留。选「全部项目」还会清空 Unity 缓存。',
      stack: true,
      control: (
        <div className="row wrap path-display">
          <select
            aria-label="整理范围"
            value={project}
            style={{ maxWidth: '68%' }}
            onChange={(e) => pickProject(e.target.value)}
          >
            <option value="">全部项目</option>
            {projects.map((path) => (
              <option key={path} value={path}>
                {path}
              </option>
            ))}
          </select>
          <button
            disabled={busy || !!action}
            className="subtle"
            onClick={() =>
              perform('clean', async () => {
                report(await api.cleanStorage(project || undefined))
                display(undefined)
              })
            }
          >
            {action === 'clean' ? '正在整理…' : '整理空间'}
          </button>
        </div>
      ),
    },
    {
      label: '最近项目',
      note: state.sites.length + ' 个项目 · 仅清空列表，原文件不变。',
      control: (
        <button
          className="subtle"
          disabled={!!action || !state.sites.length || busy}
          onClick={() => clear('sites')}
        >
          清空项目列表
        </button>
      ),
    },
    {
      label: '运行历史',
      note: state.jobs.length + ' 条记录 · 仅移除工作台中的记录，保留实验文件。',
      control: (
        <button
          className="subtle"
          disabled={!!action || !state.jobs.length || busy}
          onClick={() => clear('jobs')}
        >
          清空运行历史
        </button>
      ),
    },
  ]
  const diagnostics: Item[] = [
    {
      label: '环境检测',
      note: '检查浏览器、录像和本地组件。不打开游戏，也不调用在线模型。',
      stack: true,
      keywords: '检查 诊断 FFmpeg 依赖',
      control: (
        <div className="probe">
          <button
            className="subtle"
            disabled={!!action || busy}
            onClick={() =>
              perform('diagnose', async () => {
                show(undefined)
                show(await api.diagnose(p.browser, p.video))
              })
            }
          >
            {action === 'diagnose' ? <LoaderCircle className="spin" /> : <Stethoscope />}
            {action === 'diagnose' ? '检测中…' : tests ? '重新检测' : '运行检测'}
          </button>
          {busy && <small>任务结束后可检测。</small>}
          {tests && (
            <div role="status" className="checks">
              {tests.map((t) => (
                <div key={t.name}>
                  {t.ok ? <CheckCircle2 className="ok" /> : <CircleAlert className="warning" />}
                  <div>
                    <strong>
                      {t.name} · {t.ok ? '正常' : '需处理'}
                    </strong>
                    <small>{t.detail}</small>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ),
    },
    {
      label: '迁移偏好设置',
      note: '导出已保存的设置，不包含账号、API 连接、目录和历史记录。导入后点「保存更改」才生效。',
      stack: true,
      keywords: '导入 导出 JSON 备份',
      control: (
        <div>
          <div className="row wrap">
            <button
              className="subtle"
              disabled={!!action}
              onClick={() =>
                perform('export', async () => {
                  if (await api.exportPrefs()) report('已导出保存过的偏好设置。')
                })
              }
            >
              <ArrowDownToLine />
              导出设置
            </button>
            <button
              className="subtle"
              disabled={!!action}
              onClick={() =>
                perform('import', async () => {
                  review((await api.importPrefs()) ?? undefined)
                })
              }
            >
              <ArrowUpFromLine />
              导入设置
            </button>
          </div>
          {preview && (
            <div className="pref-import">
              <p>
                将更改{' '}
                {
                  Object.keys(preview).filter(
                    (k) => p[k as keyof Preferences] !== preview[k as keyof Preferences],
                  ).length
                }{' '}
                项设置，数据目录不变。
              </p>
              <small>
                运行方式：{{ pi: '自动', local: '本地检查', init: '生成配置' }[preview.mode]} · 模型：
                {preview.selectedModel || '自动'} · 仅本地：
                {preview.localOnly ? '开' : '关'} · 发送前确认：{preview.confirmPi ? '开' : '关'}
                {' · '}生图确认：{preview.confirmImage ? '每次询问' : '自动通过'}（沿用本机）
              </small>
              <div className="row">
                <button
                  className="subtle"
                  onClick={() => {
                    replace(preview)
                    review(undefined)
                    report('已载入设置，请核对后保存。')
                  }}
                >
                  载入设置
                </button>
                <button className="flat" onClick={() => review(undefined)}>
                  取消导入
                </button>
              </div>
            </div>
          )}
        </div>
      ),
    },
    {
      label: '键盘快捷键',
      note: '',
      stack: true,
      keywords: 'Ctrl 热键 输入 搜索 新建 设置 保存',
      control: (
        <div className="keys">
          {[
            ['新建对话', 'Ctrl N'],
            ['聚焦输入框', 'Ctrl L'],
            ['搜索会话', 'Ctrl K'],
            ['切换侧栏', 'Ctrl B'],
            ['打开设置', 'Ctrl ,'],
            ['保存设置', 'Ctrl S'],
            ['发送消息', p.submitKey === 'ctrl' ? 'Ctrl Enter' : 'Enter'],
          ].map(([name, key]) => (
            <div key={name}>
              {name}
              <kbd>{key}</kbd>
            </div>
          ))}
        </div>
      ),
    },
    {
      label: '关于 GameEvolve',
      note: info ? 'Electron ' + info.electron + ' · ' + info.platform : '读取中…',
      keywords: '版本 系统',
      control: <span className="build">v{info?.version || '…'}</span>,
    },
  ]
  return { storage, diagnostics, info, working: !!action }
}
