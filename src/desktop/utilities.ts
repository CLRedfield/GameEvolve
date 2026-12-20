import { storage, inside, plainPath } from '../storage/layout.js'
import { cliVersion } from '../adapters/cli.js'
import type { BrowserWindow } from 'electron'
import { lstat, open, opendir, readFile, realpath } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { Browser, type Channel } from '../browser/index.js'
import { writeAtomic } from '../core/workspace.js'
import { validatePrefs } from './preferences.js'
import { portableOptions } from '../skill-options.js'
import { isApiConnection } from '../model-controls.js'
import type { Diagnostic, StorageInfo } from './shared.js'

async function probeBrowser(channel: Channel, video: boolean) {
  const browser = new Browser(channel, video)
  try {
    await browser.check()
    return true
  } catch {
    return false
  } finally {
    await browser.close()
  }
}

async function probePi(): Promise<Diagnostic> {
  const name = '模型组件'
  try {
    const [{ ModelRuntime }, { InMemoryCredentialStore }, { Agent }] = await Promise.all([
      import('@earendil-works/pi-coding-agent'),
      import('@earendil-works/pi-ai'),
      import('@earendil-works/pi-agent-core'),
    ])
    // No user credential files, config overlays, token refresh or provider requests.
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    })
    if (typeof Agent === 'function' && runtime.getModels().length)
      return { name, ok: true, detail: '内置模型列表读取正常。未联网检查账号。' }
  } catch {
    // Avoid exposing dependency traces or user paths to the renderer.
  }
  return { name, ok: false, detail: '本地组件加载失败，请重新安装完整应用。' }
}

async function resources(root: string, name: string, files: string[]): Promise<Diagnostic> {
  try {
    for (const file of files) {
      const path = join(root, file)
      if (!(await lstat(path)).isFile() || !(await readFile(path, 'utf8')).trim())
        return { name, ok: false, detail: file + ' 缺失或为空，请恢复应用资源。' }
    }
    return { name, ok: true, detail: '文件读取正常。' }
  } catch {
    return { name, ok: false, detail: '资源缺失或无法读取，请重新安装完整应用。' }
  }
}

export async function inspectEnvironment(
  root: string,
  browser: Channel,
  video: boolean,
): Promise<Diagnostic[]> {
  const names = { chrome: 'Chrome', msedge: 'Edge', chromium: 'Chromium' }
  if (!Object.hasOwn(names, browser) || typeof video !== 'boolean') throw Error('诊断选项无效')
  const [ready, ...checks] = await Promise.all([
    probeBrowser(browser, video),
    probePi(),
    cliVersion().then(
      (version) => ({
        name: 'Unity CLI',
        ok: true,
        detail: '已发现 ' + version + ' · PlayMode 按工程版本启动',
      }),
      () => ({ name: 'Unity CLI（可选）', ok: false, detail: '未发现 Unity CLI。Web 游戏不受影响。' }),
    ),
    resources(root, '小游戏 UI 技能', ['skills/mini-game-design/SKILL.md']),
    resources(root, '战斗反馈技能', ['skills/combat-feedback/SKILL.md']),
    resources(root, '特效制作技能', ['skills/fine-vfx-production/SKILL.md']),
    resources(root, '实机报告', ['resources/report.html', 'resources/report.js', 'resources/report.css']),
  ])
  // A failed recorder must not misdiagnose a working browser. Retry without video only on failure.
  const launched = ready || (video && (await probeBrowser(browser, false)))
  const results: Diagnostic[] = [
    {
      name: names[browser],
      ok: launched,
      detail: launched ? '浏览器启动正常。' : '无法启动，请安装此浏览器或切换为已安装的 Chrome / Edge。',
    },
  ]
  if (video) {
    results.push({
      name: 'WebM 录像',
      ok: ready,
      detail: ready
        ? '离线录制检查通过。'
        : launched
          ? '录制失败，请检查录像组件和临时目录权限，或关闭录像。'
          : '请先修复浏览器，再检查录像。',
    })
  }
  return [...results, ...checks]
}

const filters = [{ name: 'GameEvolve 偏好设置', extensions: ['json'] }]
const version = 1
const limit = 256 * 1024

async function settingsFile(path: string, saving: boolean) {
  if (!isAbsolute(path) || extname(path).toLowerCase() !== '.json') throw Error('请选择 JSON 文件。')
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.nlink !== 1) throw Error('请选择独立的普通文件，不支持链接。')
  } catch (error) {
    if (!saving || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export async function exportSettings(win: BrowserWindow, prefs: unknown): Promise<boolean> {
  // Only the strict preferences schema is portable, never the studio state or Pi credentials.
  const preferences = validatePrefs(prefs)
  preferences.skillOptions = portableOptions(preferences.skillOptions)
  preferences.extraSkills = []
  preferences.writeMode = 'isolate'
  preferences.imageService = ''
  if (isApiConnection(preferences.selectedModel.split(':')[0])) preferences.selectedModel = ''
  const { dialog } = await import('electron')
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '导出偏好设置',
    defaultPath: join(storage?.root ?? '', 'GameEvolve.settings.json'),
    filters,
  })
  if (canceled || !filePath) return false
  if (storage && !inside(storage.root, filePath)) throw Error('请将偏好导出到 ' + storage!.root + ' 内。')
  plainPath(filePath)
  await settingsFile(filePath, true)
  await writeAtomic(filePath, JSON.stringify({ app: 'GameEvolve', version, preferences }, null, 2) + '\n')
  return true
}

export async function importSettings(win: BrowserWindow): Promise<unknown | null> {
  const { dialog } = await import('electron')
  const {
    canceled,
    filePaths: [path],
  } = await dialog.showOpenDialog(win, {
    title: '导入偏好设置',
    properties: ['openFile', 'noResolveAliases'],
    filters,
  })
  if (canceled || !path) return null
  await settingsFile(path, false)
  const file = await open(path, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.nlink !== 1 || info.size > limit)
      throw Error('请选择不超过 256 KB 的偏好文件。')
    const buffer = Buffer.alloc(info.size)
    if ((await file.read(buffer)).bytesRead !== info.size) throw Error('文件仍在写入，请稍后重试。')
    const record = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''))
    if (
      record?.app !== 'GameEvolve' ||
      record.version !== version ||
      !record.preferences ||
      typeof record.preferences !== 'object' ||
      Array.isArray(record.preferences)
    )
      throw Error('不是受支持的 GameEvolve 偏好文件。')
    // The caller validates and previews these values before applying anything.
    return record.preferences
  } catch (error) {
    if (error instanceof SyntaxError) throw Error('偏好文件不是有效的 JSON。')
    throw error
  } finally {
    await file.close()
  }
}

function categoryOf(dir: string, path: string) {
  const [area, ...parts] = relative(dir, path).split(/[\\/]/)
  switch (area) {
    case 'Runs':
      return parts.includes('evidence') ? '回放证据' : '任务与副本'
    case 'UnityCache':
      return 'Unity 缓存'
    case 'Objects':
      return '版本对象'
    case 'Releases':
      return '程序版本'
    case 'Temp':
      return '临时文件'
    case 'Previews':
      return '试玩工程'
    default:
      return '工作台与技能'
  }
}

/** Count user data plus unique historical outputs. Never follow links or open file contents. */
export async function inspectData(dir: string, outputs: string[], detailed = false): Promise<StorageInfo> {
  const groups: Record<string, number> = {}
  const pending = [dir, ...new Set(outputs)]
  const roots = pending.length
  const seen = new Set<string>()
  const folders = new Set<string>()
  const deadline = performance.now() + (detailed ? 15000 : 5000)
  const maxEntries = detailed ? 250_000 : 50_000
  let bytes = 0
  let partial = false
  for (let i = 0; i < pending.length; i++) {
    if (i >= maxEntries || performance.now() > deadline) {
      partial = true
      break
    }
    const path = pending[i]
    pending[i] = '' // release processed paths during large Library scans
    try {
      if (i < roots && (!isAbsolute(path) || dirname(resolve(path)) === resolve(path))) {
        partial = true
        continue
      }
      const info = await lstat(path, { bigint: true })
      if (
        info.isSymbolicLink() ||
        (i < roots && !info.isDirectory()) ||
        (info.isDirectory() && relative(path, await realpath(path)))
      ) {
        partial = true
        continue
      }
      const id = info.ino ? info.dev + ':' + info.ino : resolve(path)
      if (i > 0 && i < roots) folders.add(id)
      if (info.isDirectory() || info.nlink > 1n) {
        if (seen.has(id)) continue
        seen.add(id)
      }
      if (info.isFile()) {
        bytes += Number(info.size)
        if (detailed) {
          const key = categoryOf(dir, path)
          groups[key] = (groups[key] ?? 0) + Number(info.size)
        }
      } else if (info.isDirectory()) {
        for await (const entry of await opendir(path)) {
          if (pending.length >= maxEntries || performance.now() > deadline) {
            partial = true
            break
          }
          pending.push(join(path, entry.name))
        }
      }
    } catch {
      partial = true
    }
  }
  return { bytes, folders: folders.size, partial, ...(detailed ? { groups } : {}) }
}
