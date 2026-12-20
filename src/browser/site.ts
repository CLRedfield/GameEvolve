import { lstat, realpath, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import type { BrowserContext } from 'playwright'

// This is a virtual origin: never open a port or bind a server to the user's machine.
const origin = 'http://127.0.0.1:8147/'

export async function asset(root: string, url: string): Promise<string> {
  if (!url.startsWith(origin)) throw new Error('禁止外部请求')
  // Validate the raw entry before WHATWG URL parsing can normalize away '..'.
  let path = decodeURIComponent(url.slice(origin.length).split(/[?#]/, 1)[0]!)
  if (!path || path.endsWith('/')) path += 'index.html'
  const base = resolve(root)
  let file = base
  let info = await lstat(file)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('站点必须是独立目录')
  for (const part of path.split('/')) {
    if (!part || /[.: ]$|[:\\\0]/.test(part)) throw new Error('非法资源路径')
    file = join(file, part)
    info = await lstat(file)
    if (info.isSymbolicLink()) throw new Error('禁止目录链接及符号链接')
  }
  if (!info.isFile() || info.nlink !== 1) throw new Error('资源必须是独立的常规文件')
  if (relative(await realpath(base), await realpath(file)) !== relative(base, file)) {
    throw new Error('资源真实路径与请求不一致')
  }
  return file
}

// Build only modules actually loaded in the isolated browser. Never run project
// scripts, follow tsconfig plugins, resolve packages, or expose the host FS.
async function script(root: string, url: string) {
  try {
    return await asset(root, url)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    const bare = url.split(/[?#]/, 1)[0]
    if (bare.endsWith('.js')) return asset(root, bare.slice(0, -3) + '.ts')
    if (!/\/[^/.]+$/.test(bare)) throw e
    for (const ext of ['.ts', '.js', '.mjs']) {
      try {
        return await asset(root, bare + ext)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
    }
    throw e
  }
}
async function compile(file: string) {
  if ((await lstat(file)).size > 2_000_000) throw Error('TypeScript 模块过大。')
  const [ts, source] = await Promise.all([import('typescript'), readFile(file, 'utf8')])
  const result = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, isolatedModules: true },
    reportDiagnostics: true,
  })
  const problem = result.diagnostics?.find((d) => d.category === ts.DiagnosticCategory.Error)
  if (problem) throw Error(ts.flattenDiagnosticMessageText(problem.messageText, ' '))
  return result.outputText
}

export async function offline(context: BrowserContext, root: string, path: string, errors: string[]) {
  const entry = origin + path.replace(/^\//, '')
  await asset(root, entry)
  await context.route('**/*', async (route) => {
    const request = route.request()
    try {
      if (!['GET', 'HEAD'].includes(request.method())) throw new Error('只支持读取静态资源')
      const module = request.resourceType() === 'script'
      const path = await (module ? script : asset)(root, request.url())
      if (module && /\.ts$/i.test(path)) {
        await route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: await compile(path) })
      } else await route.fulfill({ path })
    } catch (error) {
      errors.push(`资源不可用：${request.url()}（${error}）`)
      await route.abort('blockedbyclient').catch(() => {}) // context may have been cancelled
    }
  })
  await context.routeWebSocket('**/*', async (socket) => {
    errors.push(`禁止 WebSocket 请求：${socket.url()}`)
    await socket.close()
  })
  return entry
}
