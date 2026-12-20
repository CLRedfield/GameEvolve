import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'

function binary() {
  const local = join(
    process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
    'Unity',
    'bin',
    'unity.exe',
  )
  const override = process.env.GAMEEVOLVE_UNITY_CLI
  if (override && !isAbsolute(override)) throw Error('GAMEEVOLVE_UNITY_CLI 必须为绝对路径')
  return override || (process.platform === 'win32' && existsSync(local) ? local : 'unity')
}
// Editors installed manually may be in the Hub registry but absent from "unity editors".
function hubEditor(version: string) {
  if (process.platform !== 'win32') return
  const roots = [join(process.env.ProgramFiles ?? 'C:/Program Files', 'Unity', 'Hub', 'Editor')]
  const hub = join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'UnityHub')
  const setting = (name: string) => {
    try {
      return JSON.parse(readFileSync(join(hub, name), 'utf8'))
    } catch {
      return undefined
    }
  }
  const entries = setting('editors-v2.json')?.data
  if (Array.isArray(entries)) {
    for (const item of entries) {
      if (item?.version !== version || !Array.isArray(item.location)) continue
      const path = item.location.find(
        (f: unknown) =>
          typeof f === 'string' && isAbsolute(f) && /[\\/]Unity\.exe$/i.test(f) && existsSync(f),
      )
      if (path) return path as string
    }
  }
  const secondary = setting('secondaryInstallPath.json')
  if (typeof secondary === 'string' && isAbsolute(secondary)) roots.unshift(secondary)
  return roots.map((r) => join(r, version, 'Editor', 'Unity.exe')).find(existsSync)
}
export function editor(version: string) {
  if (!/^\d+\.\d+\.\d+\w*$/.test(version)) throw Error('无效的 Editor 版本')
  const explicit = process.env.GAMEEVOLVE_UNITY_EDITOR
  if (explicit && (!isAbsolute(explicit) || !existsSync(explicit)))
    throw Error('GAMEEVOLVE_UNITY_EDITOR 无效')
  const file = explicit || hubEditor(version)
  return file ? ['--editor-path', file] : []
}

// No shell, model-supplied flags, automatic installs or commands against a live editor.
async function cli(args: string[], timeout: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  return new Promise<string>((resolve, reject) => {
    const child = spawn(binary(), ['--non-interactive', '--no-banner', ...args], {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    let output = '',
      stopped = false
    const append = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-6000)
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    const stop = () => {
      if (!child.pid || child.exitCode !== null || stopped) return
      stopped = true
      if (process.platform === 'win32') {
        spawn(
          join(process.env.SystemRoot!, 'System32', 'taskkill.exe'),
          ['/pid', String(child.pid), '/T', '/F'],
          { windowsHide: true, stdio: 'ignore' },
        ).on('error', () => child.kill())
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill()
        }
      }
    }
    const timer = setTimeout(stop, timeout)
    signal?.addEventListener('abort', stop, { once: true })
    const clear = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
    }
    child.on('error', () => {
      clear()
      reject(Error('无法启动 Unity CLI，请检查安装和 GAMEEVOLVE_UNITY_CLI'))
    })
    child.on('close', (code) => {
      clear()
      if (signal?.aborted) reject(signal.reason)
      else if (stopped) reject(Error('Unity CLI 运行超时'))
      else if (code !== 0)
        reject(Error('Unity CLI 退出码 ' + code + '，请检查 Editor 版本、许可、包依赖和测试结果'))
      else resolve(output.trim())
    })
  })
}
export const cliVersion = () => cli(['--version'], 15000)
export const openUnity = (root: string, version: string) => cli(['open', root, ...editor(version)], 120000)

export async function playTest(root: string, version: string, folder: string, signal?: AbortSignal) {
  const xml = join(folder, 'results.xml')
  const log = join(folder, 'editor.log')
  try {
    await cli(
      [
        'test',
        root,
        ...editor(version),
        '--mode',
        'PlayMode',
        '--filter',
        'GameEvolve.Replay.Capture',
        '--output',
        xml,
        '--timeout',
        '900',
        '--',
        '-logFile',
        log,
      ],
      930000,
      signal,
    )
    const report = await readFile(xml, 'utf8')
    if (
      !/<test-case\b(?=[^>]*fullname="GameEvolve\.Replay\.Capture")(?=[^>]*result="Passed")[^>]*>/.test(
        report,
      )
    )
      throw Error('未实际跑通 GameEvolve.PlayMode，用例缺失或未通过')
  } catch (error) {
    signal?.throwIfAborted()
    // Editor logs can contain access tokens. Return a bounded test/compile diagnostic, never the log.
    const report = await readFile(xml, 'utf8').catch(() => '')
    const messages = Array.from(report.matchAll(/<message><!\[CDATA\[([\s\S]*?)\]\]>/g), (m) => m[1].trim())
    const message = messages.reverse().find((text) => text && !/^One or more child tests/i.test(text))
    const compile = (await readFile(log, 'utf8').catch(() => '')).match(
      /^Assets[/\\].{0,300}error CS\d+:.{0,360}/m,
    )?.[0]
    throw Error('Unity PlayMode：' + (compile || message?.slice(0, 460) || (error as Error).message))
  }
}
