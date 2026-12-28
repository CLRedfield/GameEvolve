import { createRequire } from 'node:module'
import { execFile, spawn } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { promisify } from 'node:util'
import type { ClientContext, SessionConfigOption, SessionNotification } from '@agentclientprotocol/sdk'
import { plainPath, storage } from '../storage/layout.js'
import { ModelFailure } from './progress.js'

// Only explicit, absolute application paths. Never resolve an executable from a game directory.
export function agyPath() {
  const win = process.platform === 'win32'
  const exe = win ? 'agy.exe' : 'agy'
  const override = process.env.GAMEEVOLVE_AGY
  const paths = override
    ? [override]
    : [
        storage && join(storage.root, 'Antigravity', exe),
        win && process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'agy', 'bin', exe),
        join(homedir(), '.local', 'bin', exe),
      ]
  return paths.find((path): path is string => {
    try {
      return !!path && isAbsolute(path) && !!lstatSync(plainPath(path), { throwIfNoEntry: false })?.isFile()
    } catch {
      return false
    }
  })
}

// A fresh profile avoids inherited API settings, credit overages, extensions, hooks, and
// cross-judge history. The official CLI owns the Google sign-in in the OS credential store.
async function environment(home: string) {
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'PATH',
    'SystemRoot',
    'SystemDrive',
    'WINDIR',
    'PATHEXT',
    'COMSPEC',
    'USERNAME',
    'USER',
    'LANG',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'DBUS_SESSION_BUS_ADDRESS',
    'XDG_RUNTIME_DIR',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  env.HOME = env.USERPROFILE = home
  env.APPDATA = env.LOCALAPPDATA = env.XDG_CONFIG_HOME = env.XDG_CACHE_HOME = join(home, 'local')
  env.TEMP = env.TMP = env.TMPDIR = join(home, 'temp')
  const settings = join(home, '.gemini', 'antigravity-cli')
  const cwd = join(home, 'empty')
  for (const path of [settings, env.TEMP, env.APPDATA, cwd]) await mkdir(path, { recursive: true })
  await writeFile(
    join(settings, 'settings.json'),
    JSON.stringify({
      agentMode: '',
      modelProvider: '',
      useG1Credits: false,
      toolPermission: 'strict',
      allowNonWorkspaceAccess: false,
      permissions: {
        deny: ['command(*)', 'write_file(*)', 'read_file(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'],
      },
    }),
    { flag: 'wx' },
  )
  return { cwd, env, windowsHide: true }
}

type Launch = Awaited<ReturnType<typeof environment>>

// An exit code alone can also mean a metered backend. Never log or return the account name.
async function signedIn(exe: string, launch: Launch, signal: AbortSignal) {
  try {
    const { stdout } = await promisify(execFile)(exe, ['login', '--status'], {
      ...launch,
      signal,
      timeout: 10_000,
      maxBuffer: 16_384,
    })
    if (/\(Google OAuth\)\.?\s*$/.test(stdout)) return true
    throw new ModelFailure('denied', 'Antigravity 不是 Google 账号登录。请用个人账号连接，不使用 API Key。')
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ModelFailure) throw error
    if ((error as { code?: number }).code === 1) return false
    throw new ModelFailure('denied', '无法核验 Antigravity 登录。请更新官方 CLI 后重试。')
  }
}

function choices(config: SessionConfigOption[], id: string) {
  const item = config.find((option) => option.id === id)
  if (item?.type !== 'select') return []
  return item.options.flatMap((entry) => ('group' in entry ? entry.options : [entry]))
}

function configure(ctx: ClientContext, sessionId: string, initial: SessionConfigOption[]) {
  let config = initial
  const current = (id: string) => config.find((item) => item.id === id)?.currentValue
  return {
    choices: (id: string) => choices(config, id),
    async set(configId: string, value: string) {
      if (!choices(config, configId).some((item) => item.value === value))
        throw new ModelFailure('denied', 'Antigravity 的可用模型或思考档位已变化。请重新连接后选择。')
      if (current(configId) !== value) {
        const result = await ctx.request('session/set_config_option', { sessionId, configId, value })
        config = result.configOptions
      }
      if (current(configId) !== value)
        throw new ModelFailure('denied', 'Antigravity 未切换到指定模型或档位，已停止发送。')
    },
    current,
  }
}

type Options = {
  signal: AbortSignal
  login?: (message: string) => void
  update?: (update: SessionNotification['update']) => void
}

// Each request starts a new, empty session. No fs/terminal client capabilities, no
// project cwd, no MCP servers, no automatic authentication on background requests.
export async function withAntigravity<T>(
  { signal, login, update }: Options,
  run: (ctx: ClientContext, id: string, settings: ReturnType<typeof configure>) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted()
  const exe = agyPath()
  if (!exe) throw new ModelFailure('denied', '未找到 Antigravity CLI。请先安装 Google 官方 agy，再连接。')
  const { client, ndJsonStream, PROTOCOL_VERSION } = await import('@agentclientprotocol/sdk')
  signal.throwIfAborted()
  const home = await mkdtemp(join(plainPath(tmpdir()), 'ge-agy-'))
  try {
    const launch = await environment(home)
    const ready = await signedIn(exe, launch, signal)
    if (!ready && !login)
      throw new ModelFailure('denied', 'Antigravity 登录已失效，请在「模型与账号」重新连接。')
    signal.throwIfAborted()
    const child = spawn(
      exe,
      ['acp', '--disable-telemetry', '--include-default-customizations=false', '--sandbox'],
      launch,
    )
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
    child.stderr.resume()
    child.on('error', () => child.stdout.destroy())
    child.stdin.on('error', () => child.kill())
    let active: string | undefined
    const app = client({ name: 'GameEvolve' })
      .onRequest('session/request_permission', () => ({ outcome: { outcome: 'cancelled' } }))
      .onNotification('session/update', ({ params }) => {
        if (params.sessionId === active && !signal.aborted) update?.(params.update)
      })
    const input = Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
    const connection = app.connect(ndJsonStream(Writable.toWeb(child.stdin), input))
    const ctx = connection.agent
    const stop = () => {
      if (active) void ctx.notify('session/cancel', { sessionId: active }).catch(() => {})
      connection.close()
      child.kill()
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
      const init = await ctx.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'GameEvolve', version: String(createRequire(import.meta.url)('#version').version) },
      })
      if (!init.agentCapabilities?.promptCapabilities?.image)
        throw new ModelFailure('denied', '此版本的 Antigravity CLI 不支持图片，请先更新。')
      if (!ready) {
        login?.('请在浏览器中使用 Google 个人账号登录 Antigravity。')
        await ctx.request('authenticate', { methodId: 'oauth-personal' })
        if (!(await signedIn(exe, launch, signal)))
          throw new ModelFailure('denied', '未完成 Google 账号登录。')
      }
      const session = await ctx.request('session/new', { cwd: launch.cwd, mcpServers: [] })
      active = session.sessionId
      const settings = configure(ctx, active, session.configOptions ?? [])
      if (settings.current('mode') !== 'default') await settings.set('mode', 'default')
      return await run(ctx, active, settings)
    } finally {
      signal.removeEventListener('abort', stop)
      connection.close()
      child.stdin.end()
      const timer = setTimeout(() => child.kill(), 800)
      await closed
      clearTimeout(timer)
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ModelFailure) throw error
    // ACP errors can include prompt fragments and private account information.
    const reason = error instanceof Error ? error.message : ''
    if (/quota|credits|rate.limit|RESOURCE_EXHAUSTED|429/i.test(reason))
      throw new ModelFailure('denied', 'Antigravity 额度或速率已达上限。请稍后重试，未改用 API。')
    if ((error as { code?: number })?.code === -32000 || /auth|401|403|permission|sign.in/i.test(reason))
      throw new ModelFailure('denied', '无法使用当前 Google 账号，请在「模型与账号」重新连接 Antigravity。')
    if (/context.length|too many tokens|context.window/i.test(reason))
      throw new ModelFailure('context', '本次资料超出 Antigravity 上下文限制，请减少输入。')
    if (/network|timeout|unavailable|ECONNRESET|connection closed/i.test(reason))
      throw new ModelFailure('transient', 'Antigravity 连接中断，请检查网络和官方 CLI。')
    throw new ModelFailure('other', 'Antigravity 请求失败，请检查官方 CLI 版本、登录和模型权限。')
  } finally {
    await rm(plainPath(home), { recursive: true, force: true, maxRetries: 4 })
  }
}
