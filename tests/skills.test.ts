import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, realpath, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai'
import { z } from 'zod'
import { submit } from '../src/pi/client.js'
import { installSkill } from '../src/pi/author.js'
import { listSkills, resolveTaskProfile, SkillRegistry } from '../src/pi/skills.js'
import { resolveProfile, skillManifestSchema, skillOptionsSchema } from '../src/skill-options.js'

const skillsRoot = resolve('skills')

test('手选参数从同一清单生效；措辞与历史均不提前决定改动方式', async () => {
  const name = 'mini-game-design'
  const ui = (await listSkills(skillsRoot, skillsRoot)).find((entry) => entry.name === name)!
  const [scope] = ui.parameters!
  assert.equal(scope.default, 'large')
  assert.deepEqual(
    scope.choices.map((choice) => choice.value),
    ['small', 'balanced', 'large'],
  )
  assert.doesNotMatch(JSON.stringify(ui), /instruction|policy|autoSelect|担任美术总监/)
  const registry = new SkillRegistry({ skillsRoot })
  assert.equal((await registry.profile('改进 UI')).visualDefault, 'large')
  const auto = new SkillRegistry({ skillsRoot, skillOptions: { [name]: { scope: 'auto' } } })
  assert.equal((await auto.profile('改进 UI')).visualDefault, undefined)
  for (const request of [
    '改进 UI',
    'UI 不够精美，但只改细节',
    '优化界面，不要彻底重构',
    '完全重构 UI',
    '彻底重构 UI\n玩家反馈：只做局部重排',
    '局部重排\n保持现在的圆角',
    '大改',
    '大胆一点',
    '只保留按钮功能',
    '$mini-game-design',
  ]) {
    assert.equal((await registry.profile(request)).visualScope, undefined, request)
  }
  assert.doesNotMatch(await registry.read(name), /本次技能参数/)
  for (const choice of scope.choices) {
    const skillOptions = { [name]: { scope: choice.value } }
    const opts = { skillsRoot, skillOptions }
    const request = '完全重构 UI\n玩家反馈：继续'
    const active = await resolveTaskProfile(opts, request)
    assert.equal(active.visualScope, choice.value)
    assert.deepEqual(active.values, skillOptions)
    for (const stage of ['规划', '示意图', '提案'] as const) {
      const selected = await new SkillRegistry(opts).select(stage, request)
      assert.ok(selected[name].includes(active.instructions[0]))
    }
  }
})

test('大量授权技能只按完整参数组进入上下文，不保留无对应指导的策略', () => {
  const option = { label: '效果', description: '高亮', instruction: '高亮'.repeat(500) }
  const manifest = skillManifestSchema.parse({
    version: 1,
    parameters: [
      {
        key: 'mode',
        label: '强度',
        description: '强度档位',
        default: 'normal',
        choices: [
          { ...option, value: 'normal' },
          { ...option, value: 'strong' },
        ],
      },
    ],
  })
  const many = Array.from({ length: 30 }, (_, i) => ({ name: 'tiles-' + i, manifest }))
  const last = structuredClone(manifest)
  last.parameters[0].choices[0].policy = { visualScope: 'large' }
  const profile = resolveProfile([...many, { name: 'overspill', manifest: last }])
  assert.ok(profile.instructions.length > 0)
  assert.ok(Buffer.byteLength(JSON.stringify(profile.instructions)) <= 24 * 1024)
  assert.equal(profile.instructions.length, Object.keys(profile.values).length)
  assert.equal(profile.values.overspill, undefined)
  assert.equal(profile.visualScope, undefined)
})

test('无关请求、诊断文本、未授权和过期参数不能扩大 UI 改动范围', async () => {
  const skillOptions = { 'mini-game-design': { scope: 'large' }, unknown: { special: 'injected' } }
  const options = { skillsRoot, skillOptions }
  const disabled = new SkillRegistry({ ...options, uiSkill: false })
  assert.deepEqual(await disabled.profile('$mini-game-design 彻底重构 UI'), { values: {}, instructions: [] })
  const registry = new SkillRegistry(options)
  assert.equal((await registry.profile('按刚才说的做')).visualScope, 'large')
  // Pinned settings are user choices. Nonvisual experiments independently ignore layout.
  const automatic = new SkillRegistry({ skillsRoot })
  for (const request of ['彻底重构后端', '推倒重做存档', '大改特效', '本次只改逻辑']) {
    assert.equal((await automatic.profile(request)).visualScope, undefined)
    assert.deepEqual(await automatic.select('提案', request), {})
  }
  const stale = await resolveTaskProfile(
    {
      skillsRoot,
      skillOptions: { 'mini-game-design': { scope: 'removed', removed: 'injected' } },
    },
    '调整按钮布局',
  )
  assert.deepEqual(stale.values, {})
  assert.doesNotMatch(JSON.stringify(stale), /removed|injected/)
  assert.equal(skillOptionsSchema.safeParse({ constructor: { scope: 'large' } }).success, false)
  assert.equal(skillOptionsSchema.safeParse({ tiles: { mode: '../bad' } }).success, false)
})

test('技能仅预载手选内容，其余由模型按需组合；禁用优先', async () => {
  const registry = new SkillRegistry({ skillsRoot })
  assert.deepEqual(await registry.select('规划', '改版主菜单'), {})
  assert.deepEqual(await registry.select('提案', '改善打击感，受击粒子遮挡'), {})
  assert.deepEqual(
    Object.keys(await registry.select('提案', '$combat-feedback $fine-vfx-production')).sort(),
    ['combat-feedback', 'fine-vfx-production'],
  )
  assert.deepEqual(await registry.select('规划', '修复结算逻辑'), {})
  assert.deepEqual(await registry.select('规划', '修复结算逻辑，不改界面，不要用 $combat-feedback'), {})
  assert.ok((await registry.select('规划', '$combat-feedback 仔细检查'))['combat-feedback'])
  const off = new SkillRegistry({ skillsRoot, vfxSkill: false, extraSkills: ['fine-vfx-production'] })
  assert.deepEqual(await off.select('提案', '$fine-vfx-production 调整粒子特效'), {})
  await assert.rejects(off.read('fine-vfx-production'))
  await assert.rejects(off.read('../combat-feedback/SKILL.md'))
})

test('发现本机技能但只按授权发送；忽略链接、超大文件及伪装的内置技能，锁定本次快照', async (t) => {
  const home = join(await realpath(tmpdir()), 'codex-' + randomUUID())
  await mkdir(home)
  const dirs = new Set([home])
  const files: string[] = []
  t.after(async () => {
    for (const dir of dirs) assert.equal(await realpath(dir), dir)
    for (const file of files) await unlink(file)
    for (const dir of [...dirs].reverse()) await rmdir(dir)
  })
  const create = async (source: string, name: string, meta = '', body = '仅在匹配时发送') => {
    const folder = join(home, source, 'skills', name)
    await mkdir(folder, { recursive: true })
    const parents = []
    for (let path = folder; path !== home; path = dirname(path)) parents.unshift(path)
    for (const path of parents) dirs.add(path)
    const file = join(folder, 'SKILL.md')
    await writeFile(file, '---\nname: ' + name + '\ndescription: 棋盘高亮设计\n' + meta + '\n---\n' + body)
    files.push(file)
    return file
  }
  const file = await create('.gameevolve', 'tiles', 'triggers: [落子]')
  // Install to this test's private home, never to the developer's skill library.
  const draft = {
    name: 'menu-review',
    description: '菜单验证',
    triggers: ['菜单字号'],
    instructions: '先检查[字号说明](references/size.md)',
  }
  await installSkill(draft, skillsRoot, home)
  const menu = join(home, '.gameevolve/skills/menu-review')
  dirs.add(menu)
  files.push(join(menu, 'SKILL.md'))
  await assert.rejects(installSkill(draft, skillsRoot, home), /存在/)
  await assert.rejects(installSkill({ ...draft, name: '../escape' }, skillsRoot, home))
  const refs = join(menu, 'references')
  await mkdir(refs)
  dirs.add(refs)
  const size = join(refs, 'size.md')
  await writeFile(size, '以设计单位核对字号')
  files.push(size)
  const user = new SkillRegistry(
    {
      skillsRoot,
      extraSkills: [draft.name],
      lessons: [{ scope: 'skill', skill: draft.name, title: '本地经验', detail: '区分语言分支' }],
    },
    home,
  )
  await assert.rejects(user.resource(draft.name, 'references/size.md'))
  assert.match(await user.read(draft.name), /区分语言分支/)
  assert.equal(await user.resource(draft.name, 'references/size.md'), '以设计单位核对字号')
  await assert.rejects(user.resource(draft.name, 'references/../../SKILL.md'))
  await writeFile(size, '新版本')
  assert.equal(await user.resource(draft.name, 'references/size.md'), '以设计单位核对字号')
  const manifest = join(dirname(file), 'gameevolve.json')
  const choices = [
    { value: 'light', label: '浅', description: '低亮度', instruction: '仅描边' },
    {
      value: 'dark',
      label: '深',
      description: '高亮度',
      instruction: '落子时加深底色',
      autoSelect: ['落子'],
      policy: { visualScope: 'balanced' },
    },
  ]
  const intensity = { key: 'intensity', label: '高亮', description: '高亮强度', default: 'light', choices }
  const config = { version: 1, parameters: [intensity] }
  await writeFile(manifest, JSON.stringify(config))
  files.push(manifest)
  for (const parameters of [
    [intensity, intensity],
    [{ ...intensity, default: 'missing' }],
    [{ ...intensity, choices: [choices[0], choices[0]] }],
  ])
    assert.equal(skillManifestSchema.safeParse({ version: 1, parameters }).success, false)
  await create('.pi/agent', 'manual', 'disable-model-invocation: true')
  await create('.codex', 'private-draft')
  await create('.codex', 'combat-feedback')
  await create('.codex', 'oversized', '', 'x'.repeat(33000))
  const alias = join(home, '.codex/skills/redirect')
  await symlink(dirname(file), alias, process.platform === 'win32' ? 'junction' : 'dir')
  files.push(alias)
  const list = await listSkills(skillsRoot, home)
  const extras = list.filter((s) => s.source !== 'builtin')
  assert.deepEqual(extras.map((s) => s.name).sort(), ['manual', 'menu-review', 'private-draft', 'tiles'])
  assert.equal(extras.find((s) => s.name === 'tiles')?.parameters?.[0].key, 'intensity')
  assert.doesNotMatch(JSON.stringify(list), /仅在匹配时发送|SKILL\.md|落子时加深底色/)
  const skillOptions = { tiles: { intensity: 'dark' } }
  const opts = { skillsRoot, extraSkills: ['manual', 'tiles'], feedbackSkill: false, skillOptions }
  const registry = new SkillRegistry(opts, home)
  const active = await registry.profile('落子提示')
  assert.deepEqual(active.values, skillOptions)
  assert.equal(active.visualScope, 'balanced')
  const automatic = await new SkillRegistry({ ...opts, skillOptions: {} }, home).profile('落子提示')
  assert.deepEqual(automatic.values, {})
  assert.equal(automatic.visualScope, undefined)
  assert.deepEqual((await new SkillRegistry({ skillsRoot, skillOptions }, home).profile('$tiles')).values, {})
  assert.deepEqual((await registry.catalog()).map((s) => s.name).sort(), [
    'fine-vfx-production',
    'mini-game-design',
    'tiles',
  ])
  await assert.rejects(registry.read('private-draft'))
  await assert.rejects(registry.read('manual'))
  assert.deepEqual(Object.keys(await registry.select('规划', '棋盘高亮')), ['tiles'])
  assert.match((await registry.select('规划', '落子提示')).tiles, /仅在匹配时发送/)
  assert.ok((await registry.select('提案', '/skill:manual')).manual)
  await writeFile(manifest, '{broken')
  assert.match(await registry.read('tiles'), /落子时加深底色/)
  assert.doesNotMatch(await new SkillRegistry(opts, home).read('tiles'), /落子时加深底色/)
  const guidanceOnly = choices.map(({ policy, ...fields }) => fields)
  await writeFile(
    manifest,
    JSON.stringify({ version: 1, parameters: [{ ...intensity, choices: guidanceOnly }] }),
  )
  const lazy = new SkillRegistry(opts, home)
  await lazy.profile('优化 UI')
  assert.match(await lazy.read('tiles'), /落子时加深底色/)
  await writeFile(file, '---\ndescription: 更新后\n---\n下一次实验')
  assert.match(await registry.read('tiles'), /仅在匹配时发送/)
  assert.match(await new SkillRegistry(opts, home).read('tiles'), /下一次实验/)
})

test('真实 Pi 工具调用按需读取已授权技能；盲审既无工具也无目录', async () => {
  const logs: string[] = []
  const registry = new SkillRegistry({
    skillsRoot,
    skillOptions: { 'mini-game-design': { scope: 'large' } },
    log: (line) => logs.push(line),
  })
  const faux = createFauxCore({ tokensPerSecond: Infinity })
  const schema = z.strictObject({ ok: z.boolean() })
  const run = (data: object) =>
    submit(faux.getModel(), faux.streamSimple, AbortSignal.timeout(15000), schema, '测试', data, [], registry)
  const answer = () =>
    fauxAssistantMessage(fauxToolCall('submit_result', { ok: true }), { stopReason: 'toolUse' })
  faux.setResponses([
    ({ messages }) => {
      const initial = JSON.stringify(messages)
      assert.match(initial, /read_skill/)
      assert.match(initial, /fine-vfx-production/)
      assert.doesNotMatch(initial, /先选择证据路径|担任美术总监/)
      const tool = fauxToolCall('read_skill', { name: 'fine-vfx-production' })
      return fauxAssistantMessage(tool, { stopReason: 'toolUse' })
    },
    ({ messages }) => {
      assert.match(JSON.stringify(messages.at(-1)), /先选择证据路径/)
      const tool = fauxToolCall('read_skill', { name: 'mini-game-design' })
      return fauxAssistantMessage(tool, { stopReason: 'toolUse' })
    },
    ({ messages }) => {
      assert.match(JSON.stringify(messages.at(-1)), /UI 改动幅度：大（large）。担任美术总监/)
      return answer()
    },
    ({ messages }) => {
      assert.doesNotMatch(JSON.stringify(messages), /read_skill|availableSkills|fine-vfx-production/)
      return answer()
    },
  ])
  assert.deepEqual(await run({ skills: {} }), { ok: true })
  assert.deepEqual(await run({ questions: [] }), { ok: true })
  assert.deepEqual(logs, [
    'Skill · fine-vfx-production · Pi 按需读取',
    'Skill · mini-game-design · Pi 按需读取',
  ])
})
