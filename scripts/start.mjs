import { initialize } from '../dist/src/storage/layout.js'
import electron from 'electron'
import { spawn, spawnSync } from 'node:child_process'
import { cp, mkdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { lstatSync } from 'node:fs'

const data = initialize()
// Chromium cannot initialize its Windows sandbox when its executable inherits
// a low-integrity label from a checkout. Keep sandboxing on; cache the runtime
// in the user's normal application directory in this case only.
async function executable() {
  if (process.platform !== 'win32') return electron
  const probe = (path) => spawnSync(path, ['--version'], { windowsHide: true, timeout: 6000 })
  const check = probe(electron)
  if (check.status >>> 0 !== 0x80000003) return electron
  const source = dirname(electron)
  const version = (await readFile(join(source, 'version'), 'utf8')).trim()
  if (!/^v?\d+\.\d+\.\d+$/.test(version)) throw Error('无法识别 Electron 版本')
  const cache = join(data.root, 'Dev', version + '-' + process.arch)
  const binary = join(cache, 'electron.exe')
  if (!lstatSync(cache, { throwIfNoEntry: false })) {
    await mkdir(dirname(cache), { recursive: true })
    await cp(source, cache, {
      recursive: true,
      force: false,
      errorOnExist: true,
      filter: (path) => {
        if (lstatSync(path).isSymbolicLink()) throw Error('不支持运行时目录链接')
        return true
      },
    })
  }
  if (probe(binary).status !== 0) throw Error('Electron 未能启动。请检查运行时目录：' + cache)
  return binary
}
const root = resolve(import.meta.dirname, '..')
const child = spawn(await executable(), [root, ...process.argv.slice(2)], { stdio: 'inherit', cwd: root })
child.once('exit', (code) => {
  process.exitCode = code ?? 1
})
