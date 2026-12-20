// Build a portable Electron directory from the existing lockfile and installed runtime.
// Electron's own loader installs its runtime when absent. Releases are never reused.
import { windowsHome, inside, plainPath } from '../dist/src/storage/layout.js'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, lstatSync } from 'node:fs'
import {
  access,
  copyFile,
  cp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'

const root = resolve(import.meta.dirname, '..')
const runtime = join(root, 'node_modules/electron/dist')
const playwright = join(root, 'node_modules/playwright-core')
const sources = ['dist/src', 'dist/ui', 'resources', 'skills', 'package.json']
const { productName, version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const compiler = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')

function destination() {
  const { values } = parseArgs({ options: { out: { type: 'string' } } })
  const base = join(windowsHome, 'Releases')
  const path = values.out ?? join(base, Date.now() + '-' + randomUUID().slice(0, 8))
  if (!isAbsolute(path) || !inside(base, path) || !relative(base, path))
    throw Error('--out 必须在 ' + base + ' 下')
  return plainPath(resolve(path))
}

async function encoder() {
  const { browsers } = JSON.parse(await readFile(join(playwright, 'browsers.json'), 'utf8'))
  const ffmpeg = browsers.find((pkg) => pkg.name === 'ffmpeg')
  const override = ffmpeg?.revisionOverrides?.win64
  const revision = override || ffmpeg?.revision
  if (!/^\d+$/.test(revision)) throw new Error('无法识别 Playwright 录像组件版本')
  const folder = (override ? 'ffmpeg_win64_special-' : 'ffmpeg-') + revision
  const env = process.env.PLAYWRIGHT_BROWSERS_PATH
  const cache =
    env === '0'
      ? join(playwright, '.local-browsers')
      : env
        ? resolve(process.env.INIT_CWD || process.cwd(), env)
        : join(process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local'), 'ms-playwright')
  const source = join(cache, folder)
  // Never package arbitrary cache contents or a different version found on PATH.
  const files = ['ffmpeg-win64.exe', 'COPYING.LGPLv2.1']
  for (const name of files) {
    const path = join(source, name)
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info?.isFile() || !info.size || relative(path, await realpath(path))) {
      throw new Error('缺少有效的 ' + path + '，请运行 npx playwright install ffmpeg')
    }
  }
  return { source, folder, files }
}

async function dependencies() {
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
  const modules = []
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path || pkg.dev === true) continue
    if (
      pkg.link ||
      !path.startsWith('node_modules/') ||
      path.split('/').some((part) => !part || part.startsWith('.') || /[:\\]/.test(part))
    ) {
      throw new Error('不支持的依赖路径：' + path)
    }
    const source = join(root, path)
    const info = lstatSync(source, { throwIfNoEntry: false })
    if (!info && pkg.optional) continue
    if (!info?.isDirectory() || relative(source, await realpath(source))) {
      throw new Error('依赖缺失或使用了目录链接，请运行 npm ci：' + path)
    }
    modules.push(path)
  }
  return modules
}

// Limit pruning to installed dependencies. Keep project assets (including
// Markdown skills and the Unity probe), legal notices and lazy SDK adapters.
function runtimeDependency(file) {
  if (/(?:license|licence|notice|copyright)/i.test(file)) return true
  if (/\.(?:[cm]?ts|map|tsbuildinfo|scss)$/i.test(file)) return false
  if (/(?:^|\/)(?:__tests__|tests|examples|docs|dist-types|\.github)(?:\/|$)/.test(file)) return false
  if (/(?:^|\/)(?:changelog|contributing|history)\.md$/i.test(file)) return false
  // GameEvolve calls transpileModule, not tsc or the language server.
  if (file.startsWith('typescript/lib/')) return file === 'typescript/lib/typescript.js'
  // The desktop uses Pi as a library, not its bundled CLI, and Playwright
  // for browser control, not its test runner or interactive trace viewer.
  if (file.startsWith('@earendil-works/pi-coding-agent/dist/bundle/')) return false
  if (file.startsWith('@agentclientprotocol/sdk/schema/')) return false
  if (file.startsWith('playwright/lib/') || file.startsWith('playwright-core/lib/vite/')) return false
  if (file.startsWith('@google/genai/dist/') && !file.startsWith('@google/genai/dist/node')) return false
  return true
}

const copyOptions = {
  recursive: true,
  force: false,
  errorOnExist: true,
  filter(path) {
    if (
      basename(path) === 'node_modules' ||
      path === join(runtime, 'resources/default_app.asar') ||
      path === join(runtime, 'electron.exe') ||
      path === join(runtime, 'version') ||
      (dirname(path) === join(runtime, 'locales') &&
        !['en-US.pak', 'zh-CN.pak', 'zh-TW.pak'].includes(basename(path)))
    )
      return false
    if (lstatSync(path).isSymbolicLink()) throw new Error('不打包符号链接：' + path)
    return true
  },
}

// Walk each lockfile package separately. Create a directory only if a file
// below it ships, so removed type trees don't leave empty folders.
async function copyDependency(dir, app) {
  let created = false
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.local-browsers') continue
    const file = dir + '/' + entry.name
    if (entry.isSymbolicLink()) throw new Error('不打包符号链接：' + file)
    if (entry.isDirectory()) {
      await copyDependency(file, app)
    } else if (entry.isFile() && runtimeDependency(file.slice('node_modules/'.length))) {
      if (!created) await mkdir(join(app, dir), { recursive: true })
      created = true
      await copyFile(join(root, file), join(app, file), constants.COPYFILE_EXCL)
    }
  }
}

// Explorer reads the executable's resource table, not BrowserWindow.icon.
// Only write the new distribution; never modify the installed Electron runtime.
async function writeRuntime(destination) {
  const exe = NtExecutable.from(await readFile(join(runtime, 'electron.exe')))
  const resources = NtExecutableResource.from(exe)
  const icons = Data.IconFile.from(await readFile(join(root, 'resources/mark.ico'))).icons
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries)
  if (!groups.length || !icons.length) throw new Error('无法识别应用图标或 Electron 图标资源')
  const primary = groups[0].id
  for (const { id, lang } of groups) {
    if (id !== primary) continue
    Resource.IconGroupEntry.replaceIconsForResource(
      resources.entries,
      id,
      lang,
      icons.map((icon) => icon.data),
    )
  }
  // Make Explorer show the shipped app and version, rather than Electron's.
  for (const info of Resource.VersionInfo.fromEntries(resources.entries)) {
    info.setFileVersion(version + '.0')
    info.setProductVersion(version + '.0')
    for (const language of info.getAllLanguagesForStringValues()) {
      info.setStringValues(language, {
        ProductName: productName,
        FileDescription: productName + ' ' + version,
        FileVersion: version,
        ProductVersion: version,
        InternalName: productName,
        OriginalFilename: basename(destination),
      })
    }
    info.outputToResourceEntries(resources.entries)
  }
  resources.outputResource(exe)
  await writeFile(destination, new Uint8Array(exe.generate()), { flag: 'wx' })
}

// Keep Electron's DLLs, ICU data, locales and resources together. Only a small
// windowless entry point lives at the root; it works from any working directory.
async function writeLauncher(destination) {
  const temp = join(tmpdir(), 'codex-' + randomUUID())
  await mkdir(temp)
  const metadata = join(temp, 'version.cs')
  try {
    await writeFile(
      metadata,
      `using System.Reflection;
[assembly: AssemblyProduct("${productName}")]
[assembly: AssemblyTitle("${productName} ${version}")]
[assembly: AssemblyVersion("${version}.0")]`,
      { flag: 'wx' },
    )
    execFileSync(
      compiler,
      [
        '/nologo',
        '/target:winexe',
        '/platform:x64',
        '/optimize+',
        '/codepage:65001',
        '/win32icon:' + join(root, 'resources/mark.ico'),
        '/out:' + destination,
        join(root, 'scripts/launcher.cs'),
        metadata,
      ],
      { windowsHide: true, stdio: 'inherit' },
    )
  } finally {
    await unlink(metadata).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    await rmdir(temp)
  }
}

async function build() {
  if (process.platform !== 'win32') throw new Error('请在 Windows 上使用本机 Electron 运行时打包')
  const output = destination()
  await access(compiler)
  const modules = await dependencies()
  // Electron 45 defers the official binary installation until first import.
  if (!lstatSync(join(runtime, 'electron.exe'), { throwIfNoEntry: false })) await import('electron')
  const media = await encoder()
  for (const name of [
    'dist/src/desktop/main.js',
    'dist/src/desktop/preload.cjs',
    'dist/ui/index.html',
    'resources/mark.ico',
    'node_modules/electron/dist/electron.exe',
  ]) {
    await access(join(root, name))
  }
  await mkdir(dirname(output), { recursive: true })
  const target = join(await realpath(dirname(output)), basename(output))
  for (const dir of ['node_modules', ...sources]) {
    const path = relative(join(root, dir), target)
    if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)) {
      throw new Error('输出目录不能位于打包输入内：' + dir)
    }
  }
  await mkdir(target) // Exclusive: no merging, overwriting or clearing old versions.
  console.log('打包目录：' + target)
  // cp(..., {errorOnExist:true}) can reject even an existing empty directory.
  const bundle = join(target, 'app')
  await mkdir(bundle)
  for (const file of await readdir(runtime)) await cp(join(runtime, file), join(bundle, file), copyOptions)
  const app = join(bundle, 'resources/app')
  for (const path of sources) await cp(join(root, path), join(app, path), copyOptions)
  const recorder = join(app, 'browsers', media.folder)
  await mkdir(recorder, { recursive: true })
  for (const file of media.files)
    await copyFile(join(media.source, file), join(recorder, file), constants.COPYFILE_EXCL)
  console.log('已包含 Playwright 录像组件与许可证：' + media.folder)

  // Finish parent packages before creating their nested node_modules directories.
  const levels = Map.groupBy(modules, (path) => path.split('node_modules/').length)
  for (const depth of [...levels.keys()].sort((a, b) => a - b)) {
    const queue = levels.get(depth).values()
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (const path of queue) await copyDependency(path, app)
      }),
    )
  }
  // Vite bundles these libraries into the renderer; retain their licenses without dev trees.
  const notices = join(bundle, 'resources/licenses')
  await mkdir(notices, { recursive: true })
  for (const name of ['react', 'react-dom', 'scheduler', 'lucide-react']) {
    await copyFile(
      join(root, 'node_modules', name, 'LICENSE'),
      join(notices, name + '.txt'),
      constants.COPYFILE_EXCL,
    )
  }
  const exe = join(target, 'GameEvolve.exe')
  await writeRuntime(join(bundle, 'GameEvolve.exe'))
  await writeLauncher(exe)
  console.log(`已打包 ${modules.length} 个运行时依赖：${exe}`)
}

await build()
