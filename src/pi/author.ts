import { personalSkills } from '../storage/layout.js'
import { mkdir, realpath, writeFile, rmdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { z } from 'zod'
import { draftSchema, type SkillDraft } from '../agent/lessons.js'
import { builtinSwitches } from '../skill-options.js'
import { privateText } from '../adapters/project.js'
import { createClient } from './client.js'
import { listSkills } from './skills.js'
import { isApiConnection } from '../model-controls.js'

export function draftSkill(
  request: string,
  skillsRoot: string,
  signal?: AbortSignal,
  selected?: { provider?: string; model?: string },
) {
  const description = z.string().trim().min(1).max(5000).parse(request)
  if (privateText.test(description)) throw Error('请先移除疑似凭据')
  const subscriptionOnly = !isApiConnection(selected?.provider ?? '')
  return createClient({ skillsRoot, subscriptionOnly, signal, ...selected })(
    draftSchema,
    '把用户描述整理为可复用的游戏开发 Skill。name 用小写英文短横线；description 明确适用与不适用范围。triggers 列出便于理解适用场景的示例，而非自动执行指令。instructions 用中文 Markdown，包含可操作流程、所需证据、验收与停止条件。不要包含文件头、脚本、系统命令、凭据、联网或绕过宿主权限的要求。区分具体项目观察与通用规则。',
    { description },
    [],
  )
}

export async function installSkill(input: SkillDraft, root: string, home = homedir()) {
  const draft = draftSchema.parse(input)
  const { name, description, triggers, instructions } = draft
  if (
    builtinSwitches.has(name) ||
    /^(con|aux|nul|prn|com\d|lpt\d)$/i.test(name) ||
    (await listSkills(root, home)).some((item) => item.name.toLowerCase() === name.toLowerCase())
  )
    throw Error('技能名称已存在或保留，请换一个名称。')
  const content = [
    '---',
    'name: ' + JSON.stringify(name),
    'description: ' + JSON.stringify(description),
    'triggers: ' + JSON.stringify(triggers),
    '---',
    '',
    instructions,
    '',
  ].join('\n')
  if (privateText.test(content) || content.includes('\0') || Buffer.byteLength(content) > 32768)
    throw Error('技能内容过长或含疑似凭据')
  const folder = personalSkills(home)
  const base = dirname(folder)
  for (const dir of [base, folder]) {
    await mkdir(dir, { recursive: true })
    if (relative(dir, await realpath(dir))) throw Error('技能目录不能为链接')
  }
  const dest = join(folder, name)
  await mkdir(dest)
  try {
    if (relative(dest, await realpath(dest))) throw Error('请检查技能目录')
    await writeFile(join(dest, 'SKILL.md'), content, { flag: 'wx' })
  } catch (error) {
    await rmdir(dest).catch(() => {})
    throw error
  }
  return name
}
