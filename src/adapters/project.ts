import { readFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'

export type Engine = 'web' | 'unity'
export type ProjectInfo = {
  engine: Engine
  version?: string
  scenes: string[]
  entry: string
}

export async function identify(root: string): Promise<ProjectInfo> {
  const marker = join(root, 'ProjectSettings', 'ProjectVersion.txt')
  const info = await lstat(marker).catch(() => null)
  if (!info) return { engine: 'web', entry: 'index.html', scenes: [] }
  for (const dir of ['ProjectSettings', 'Packages', 'Assets'])
    if (!(await lstat(join(root, dir))).isDirectory()) throw Error('Unity 项目缺少普通目录：' + dir)
  if (!info.isFile() || info.size > 4096) throw Error('Unity 工程版本文件无效')
  const version = (await readFile(marker, 'utf8')).match(/m_EditorVersion:\s*(\d+\.\d+\.\d+\w*)/)?.[1]
  if (!version) throw Error('无法确定 Unity 版本')
  const build = join(root, 'ProjectSettings', 'EditorBuildSettings.asset')
  const settings = (await lstat(build).catch(() => null))?.isFile() ? await readFile(build, 'utf8') : ''
  const scenes = Array.from(
    settings.matchAll(/enabled:\s*1\s+path:\s*(Assets\/[^\r\n]+?\.unity)\s*$/gm),
    (m) => m[1],
  )
  return { engine: 'unity', version, scenes, entry: scenes[0] ?? '' }
}

const forbidden =
  /(?:^|\/)(?:secrets?|credentials?|auth|tokens?|private|\.env|google-services|service[-_]?account|firebase[-_]?config)(?:[./_-]|$)/i
export function authorable(engine: Engine, path: string) {
  return engine === 'unity'
    ? /^Assets\//.test(path) &&
        !/\/(?:Editor|Tests?|Plugins|Editor Default Resources|StreamingAssets|ThirdParty)\//i.test(path) &&
        /\.(cs|shader|hlsl|cginc|uxml|uss|json|txt|csv|mat|asset|prefab|unity)$/i.test(path)
    : /\.(html|css|m?js|ts|json|svg)$/i.test(path)
}
export const automatic = (path: string) =>
  !forbidden.test(path) &&
  !/(?:^|\/)(?:vendor|dist-libs|packages?|generated|libraries|external|sdk)\/|\.min\.(js|css)$|\.d\.ts$/i.test(
    path,
  )
// New source modules live at the Web root in a reserved namespace. No
// directories, manifests, hidden files, platform devices or build scripts.
export const creationModule = (path: string) => /^ge-[a-z][a-z0-9_-]{0,55}\.(?:m?js|css|json|svg)$/.test(path)
export const privateText =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_)[\w-]{18,}|\bBearer\s+[\w.-]{20,}|(?:api[_-]?key|password|secret|access[_-]?token)["']?\s*[:=]\s*["'][^"'\r\n]{8,}/i
