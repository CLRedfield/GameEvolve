// Build a portable Electron directory from the existing lockfile and installed runtime.
// Electron's own loader installs its runtime when absent. Releases are never reused.
import { windowsHome, inside, plainPath } from '../dist/src/storage/layout.js'
import { randomUUID } from 'node:crypto'
import { constants, lstatSync } from 'node:fs'
import { access, copyFile, cp, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'

const root = resolve(import.meta.dirname, '..')
const runtime = join(root, 'node_modules/electron/dist')
const playwright = join(root, 'node_modules/playwright-core')
const sources = ['dist/src', 'dist/ui', 'resources', 'skills', 'package.json']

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

const copyOptions = {
  recursive: true,
  force: false,
  errorOnExist: true,
  filter(path) {
    // Nested packages are copied separately using each precise lockfile path.
    if (
      basename(path) === 'node_modules' ||
      path === join(playwright, '.local-browsers') ||
      path === join(runtime, 'resources/default_app.asar') ||
      path === join(runtime, 'electron.exe')
    )
      return false
    if (lstatSync(path).isSymbolicLink()) throw new Error('不打包符号链接：' + path)
    return true
  },
}

// Explorer reads the executable's resource table, not BrowserWindow.icon.
// Only write the new distribution; never modify the installed Electron runtime.
async function writeLauncher(destination) {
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
  const { productName, version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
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

async function build() {
  if (process.platform !== 'win32') throw new Error('请在 Windows 上使用本机 Electron 运行时打包')
  const output = destination()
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
  for (const file of await readdir(runtime)) await cp(join(runtime, file), join(target, file), copyOptions)
  const app = join(target, 'resources/app')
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
        for (const path of queue) await cp(join(root, path), join(app, path), copyOptions)
      }),
    )
  }
  // Vite bundles these libraries into the renderer; retain their licenses without dev trees.
  const notices = join(target, 'resources/licenses')
  await mkdir(notices, { recursive: true })
  for (const name of ['react', 'react-dom', 'scheduler', 'lucide-react']) {
    await copyFile(
      join(root, 'node_modules', name, 'LICENSE'),
      join(notices, name + '.txt'),
      constants.COPYFILE_EXCL,
    )
  }
  const exe = join(target, 'GameEvolve.exe')
  await writeLauncher(exe)
  console.log(`已打包 ${modules.length} 个运行时依赖：${exe}`)
}

await build()
