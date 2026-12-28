import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { writeAtomic } from './files.js'

export const windowsHome = 'D:\\GameEvolve'
const settingsRoot = () => join(process.env.LOCALAPPDATA || homedir(), 'GameEvolve')
const preference = () => join(settingsRoot(), 'location.json')

// Both entry points resolve the same profile before loading Pi or Electron.
// An explicitly selected drive going offline must not fork the user's history.
export function dataLocation() {
  const override = process.env.GAMEEVOLVE_HOME
  if (override) return { home: checkedHome(override), source: 'environment' as const }
  const file = plainPath(preference())
  if (existsSync(file)) {
    const value = JSON.parse(readFileSync(file, 'utf8'))
    const home = checkedHome(value.home)
    if (!existsSync(home))
      throw Error('找不到选定的数据目录：' + home + '。请接入该磁盘，或设置 GAMEEVOLVE_HOME。')
    return { home, source: 'preference' as const }
  }
  const local = join(settingsRoot(), 'Data')
  const home =
    process.platform !== 'win32'
      ? join(homedir(), '.gameevolve')
      : existsSync(windowsHome) || (!existsSync(local) && existsSync(dirname(windowsHome)))
        ? windowsHome
        : local
  return { home, source: 'default' as const }
}

export function checkedHome(path: string) {
  if (
    typeof path !== 'string' ||
    !isAbsolute(path) ||
    !relative(dirname(resolve(path)), resolve(path)) ||
    (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(path))
  )
    throw Error('请选择本机磁盘上的独立数据文件夹。')
  return plainPath(resolve(path))
}

export async function selectHome(path: string) {
  if (process.env.GAMEEVOLVE_HOME) throw Error('当前由 GAMEEVOLVE_HOME 指定数据目录。')
  const home = checkedHome(path)
  if (storage && home !== storage.root && (inside(storage.root, home) || inside(home, storage.root)))
    throw Error('新的数据目录不能与当前目录相互包含。')
  if (existsSync(home) && !isProfile(home))
    throw Error('目标已存在且不是 GameEvolve 数据目录，请选择其他位置。')
  prepare(home)
  directory(settingsRoot())
  await writeAtomic(plainPath(preference()), JSON.stringify({ home }))
}

export function isProfile(home: string) {
  const { desktop, agent, runs, objects } = layout(home)
  return [desktop, agent, runs, objects].every((dir) =>
    lstatSync(plainPath(dir), { throwIfNoEntry: false })?.isDirectory(),
  )
}
export function inside(root: string, target: string) {
  const part = relative(root, target)
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}

// Check every existing component before mkdir, not after following a junction.
export function plainPath(path: string) {
  for (let p = resolve(path); p !== dirname(p); p = dirname(p)) {
    const file = lstatSync(p, { throwIfNoEntry: false })
    if (file?.isSymbolicLink() || (file?.isFile() && file.nlink !== 1)) throw Error('不接受链接：' + p)
    if (file) {
      if (relative(realpathSync.native(p), p)) throw Error('存储目录实际位置不一致：' + p)
      break
    }
  }
  return path
}

export function directory(path: string) {
  plainPath(path)
  mkdirSync(path, { recursive: true, mode: 0o700 })
  if (relative(path, realpathSync.native(path))) throw Error('存储目录实际位置不一致：' + path)
  return path
}

export function layout(home: string) {
  const root = resolve(home)
  const runs = join(root, 'Runs')
  return {
    root,
    runs,
    history: join(runs, '.gameevolve'),
    desktop: join(root, 'Desktop'),
    temp: join(root, 'Temp'),
    objects: join(root, 'Objects'),
    previews: join(root, 'Previews'),
    skills: join(root, 'Skills'),
    unity: join(root, 'UnityCache'),
    agent: join(root, 'Pi'),
    logs: join(root, 'Logs'),
  }
}
export type Layout = ReturnType<typeof layout>
export let storage: Layout | undefined
export function personalSkills(home = homedir()) {
  return storage && home === homedir() ? storage.skills : join(home, '.gameevolve', 'skills')
}

export function requireOutput(path: string) {
  if (!storage) return
  if (![storage.runs, storage.history].includes(dirname(resolve(path))) || !inside(storage.runs, path))
    throw Error('新任务只能写入 ' + storage.runs + ' 下的独立子目录。')
  plainPath(path)
}

// Only the two product entry points set the process-wide runtime. Library
// consumers that supply their own output directory never mutate OS settings.
function prepare(home: string) {
  const paths = layout(home)
  try {
    const fresh = !existsSync(paths.root)
    directory(paths.root)
    if (fresh && process.platform === 'win32') {
      const sys = join(process.env.SystemRoot!, 'System32')
      const sid = execFileSync(join(sys, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
        windowsHide: true,
        encoding: 'utf8',
      }).match(/S-1-[0-9-]+/)?.[0]
      if (!sid) throw Error('无法识别当前 Windows 用户')
      execFileSync(
        join(sys, 'icacls.exe'),
        [paths.root, '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F', '*S-1-5-18:(OI)(CI)F'],
        { windowsHide: true },
      )
    }
    for (const dir of Object.values(paths)) directory(dir)
  } catch (e) {
    throw Error('不能使用 ' + paths.root + '，请检查磁盘和目录权限。不会改用其他位置。' + String(e))
  }
  return paths
}

export function initialize() {
  const paths = prepare(dataLocation().home)
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = paths.temp
  process.env.PI_CODING_AGENT_DIR = paths.agent
  process.env.XDG_CACHE_HOME = join(paths.root, 'Cache')
  storage = paths
  return paths
}
