import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import type { RunHooks, Status } from '../src/core/contracts.js'
import { entriesThrough, latestCards, type CardAction } from '../src/studio/journal.js'
import { current, chain, playable, restoreBooks } from '../src/routes.js'
import { defaults } from '../src/desktop/preferences.js'
import type { Job } from '../src/desktop/shared.js'
import { Meter } from '../src/storage/meter.js'
import { ProducerBudget } from '../src/desktop/producer-budget.js'
import {
  initialEpisode,
  producerPlan,
  nextEpisode,
  stageLimit,
  finishEpisode,
  interruptEpisode,
} from '../src/studio/producer.js'
import { Store } from '../src/desktop/store.js'
import { contextFor, continueTask, restoreThreads } from '../src/desktop/thread.js'
import type { run, Task } from '../src/engine.js'

// Keep the real persistence and transfer logic. Only the runner is controlled:
// each test decides exactly when Pi consumes guidance and finishes a task.
async function studio(t: TestContext, onNotify?: (job: Job) => void) {
  const dir = join(await realpath(tmpdir()), 'codex-' + randomUUID())
  await mkdir(dir)
  const runs: {
    task: Task
    signal: AbortSignal
    hooks: RunHooks
    finish: (status: Status) => void
  }[] = []
  const execute: typeof run = (task, _output, _root, signal, _log, hooks = {}) =>
    new Promise<Status>((finish, reject) => {
      runs.push({ task, signal, hooks, finish })
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  const events: Job[] = []
  const notify = (job: Job) => {
    events.push(structuredClone(job))
    onNotify?.(job)
  }
  const restore = () => new Store(dir, dir, notify, undefined, execute)
  const store = restore()
  t.after(async () => {
    await store.stop()
    assert.equal(await realpath(dir), dir)
    for (const name of await readdir(dir)) {
      assert.ok(['studio.json', 'studio.json.tmp'].includes(name))
      await unlink(join(dir, name))
    }
    await rmdir(dir)
  })
  const task: Task = { mode: 'pi', site: join(dir, 'game'), goal: '统一界面风格', rounds: 3 }
  return { dir, runs, events, restore, store, task }
}

test('制作人跨阶段累计额度：保留后续尝试，验收与重做分流，独立交付不再需要模型', () => {
  const input = { id: randomUUID(), digest: '1'.repeat(64), recipe: '2'.repeat(64) }
  const edit = { kind: 'improve' as const, rounds: 2, review: false, instruction: '减少误触' }
  const plan = producerPlan.parse({
    goal: '验证核心玩法',
    steps: [edit, { ...edit, review: true }],
    minutes: 2,
    model: 'demo:vision',
    maxCalls: 4,
    minChecks: 1,
  })
  assert.equal(producerPlan.safeParse({ ...plan, model: '' }).success, false)
  assert.equal(producerPlan.safeParse({ ...plan, steps: [] }).success, false)
  assert.equal(producerPlan.safeParse({ ...plan, minChecks: 0 }).success, false)
  const start = initialEpisode(randomUUID(), plan, input)
  assert.equal(stageLimit(start), 3)
  let now = 0,
    writes = 0
  const budget = new ProducerBudget(start, () => now)
  const meter = new Meter(stageLimit(start), (usage) => budget.charge(usage, () => writes++))
  now = 1200
  meter.consume()
  meter.consume()
  assert.equal(interruptEpisode(start, '崩溃').spentMs, 16200)
  assert.equal(writes, 2)
  now = 8400
  budget.settle()
  assert.equal(start.spentMs, 8400)
  const proof = {
    id: start.run,
    digest: '3'.repeat(64),
    recipe: '4'.repeat(64),
    files: 1,
    checks: 6,
    scenes: 2,
    steps: 8,
    repeats: 0,
  }
  assert.equal(finishEpisode(start).phase, 'blocked')
  const held = finishEpisode({ ...start, pause: true }, proof)
  assert.equal(held.phase, 'hold')
  const redo = nextEpisode(held, '重做')
  assert.deepEqual(redo.input, input)
  assert.equal(stageLimit(redo), 1)
  assert.equal(redo.index, 0)
  const next = nextEpisode(held)
  assert.equal(next.input.id, start.run)
  assert.equal(next.index, 1)
  assert.equal(stageLimit(next), 2)
  const second = new ProducerBudget(next, () => now)
  const usage = new Meter(stageLimit(next), (s) => second.charge(s, () => writes++))
  usage.consume()
  usage.consume()
  assert.throws(usage.consume, /调用上限/)
  now += 2900
  second.settle()
  const reviewed = finishEpisode(next, { ...proof, id: randomUUID() })
  assert.equal(reviewed.phase, 'review')
  assert.equal(reviewed.spentMs, 11300)
  assert.equal(reviewed.calls, 4)
  assert.throws(() => nextEpisode(reviewed, '重做'), /调用额度/)
  const delivery = nextEpisode(reviewed)
  assert.equal(delivery.index, 2)
  assert.equal(stageLimit(delivery), 0)
  const final = new ProducerBudget(delivery, () => now)
  now += 120000
  final.settle()
  assert.equal(delivery.spentMs, 120000)
  assert.equal(finishEpisode(delivery, proof).phase, 'blocked')
  assert.throws(() => nextEpisode({ ...reviewed, spentMs: 120000 }), /时间已用完/)
})

test('制作分支在调用前落账；重启、停机、普通队列、失效授权与回退不能隐式重发', async (t) => {
  const { store, task, runs, restore } = await studio(t)
  store.preferences({ ...defaults, writeMode: 'direct', extraSkills: ['test-skill'], imageMode: 'always' })
  const root = store.start({ ...task, mode: 'local', rounds: 0, goal: undefined })
  runs[0].hooks.checkpoint?.(true)
  runs[0].finish('passed')
  await flush()
  const book = () => store.data.books![root.threadId!]
  const input = { id: root.id, digest: '1'.repeat(64), recipe: '2'.repeat(64) }
  const plan = producerPlan.parse({
    goal: '提高可读性',
    steps: [{ kind: 'improve', rounds: 2, review: false, instruction: '提示过载' }],
    minutes: 4,
    model: 'test:vision',
    maxCalls: 3,
    minChecks: 1,
  })
  const job = store.producer.start(root, plan, input, current(book()).id)
  assert.equal(book().routes.length, 2)
  assert.equal(book().main, root.id)
  assert.equal(current(book()).id, job.id)
  assert.equal(job.producer?.run, job.id)
  assert.equal(job.writeMode, 'isolate')
  assert.ok(job.exportOnly)
  assert.equal(job.task.imageMode, 'off')
  assert.equal(job.task.subscriptionOnly, true)
  assert.deepEqual(job.task.extraSkills, [])
  assert.equal(runs[1].hooks.policy?.maxCalls, 3)
  assert.equal(runs[1].hooks.expectedInput, input.digest)
  assert.equal(runs[1].hooks.expectedWebRecipe, input.recipe)
  const meter = new Meter(3, runs[1].hooks.usage)
  meter.consume()
  const restored = restore()
  const interrupted = restored.job(job.id)
  assert.equal(interrupted.status, 'stopped')
  assert.equal(interrupted.producer?.phase, 'blocked')
  assert.equal(interrupted.producer?.calls, 1)
  assert.ok(interrupted.producer!.spentMs >= 15000)
  assert.equal(runs.length, 2)
  assert.throws(() => store.post(job.id, '绕开授权', 'followup'))
  assert.throws(() => store.retryTask(job.id), /制作人/)
  store.producer.action(job, { kind: 'hold' })
  meter.consume()
  await store.stop()
  assert.equal(job.producer?.phase, 'blocked')
  assert.equal(job.producer?.calls, 2)
  const action = { kind: 'retry' as const, note: '复核提示' }
  store.preferences({ ...defaults, localOnly: true })
  assert.throws(() => store.producer.action(job, action), /仅本地模式/)
  assert.equal(job.producer?.phase, 'blocked')
  assert.equal(runs.length, 2)
  store.preferences(defaults)
  const retry = store.producer.action(job, action)
  assert.equal(runs[2].hooks.policy?.maxCalls, 1)
  assert.equal(retry.task.site, join(root.output, 'play'))
  assert.equal(retry.parent, job.id)
  assert.equal(retry.producer?.calls, 2)
  new Meter(1, runs[2].hooks.usage).consume()
  runs[2].finish('failed')
  await flush()
  assert.throws(() => store.producer.action(retry, action), /调用额度/)
  store.manage(root.threadId!, { kind: 'rewind', id: job.id })
  assert.throws(() => store.producer.action(job, action), /最新阶段/)
  store.manage(root.threadId!, { kind: 'restore', id: retry.id })
  assert.equal(store.producer.action(retry, { kind: 'cancel' }).producer?.phase, 'cancelled')
  assert.equal(restore().job(retry.id).producer?.phase, 'cancelled')
  assert.equal(runs.length, 3)
})

test('消息附件只按内容复用，追问不自动携带，最后一个引用删除后才清理', async (t) => {
  const { dir, store, runs, restore } = await studio(t)
  const refs = join(dir, 'References')
  const image = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 217]).toString('base64')
  const chat: Task = { site: '', mode: 'pi', chat: true, feedback: '看图说说' }
  try {
    assert.throws(() => store.start(chat, undefined, undefined, undefined, ['file:///local.jpg']), /参考图/)
    assert.throws(() => store.references.paths(['../outside']))
    const first = store.start(chat, undefined, undefined, undefined, [image, image])
    assert.equal(runs[0].hooks.references?.length, 1)
    assert.equal(first.references?.length, 1)
    assert.equal(store.references.preview(first, 0), image)
    assert.throws(() => store.references.preview(first, 1))
    runs[0].finish('passed')
    await flush()
    const message = '字'.repeat(8000)
    const follow = store.start(continueTask(first, message, { chat: true }, defaults), first.id)
    assert.equal(follow.task.feedback, message)
    assert.equal(runs[1].hooks.references, undefined)
    assert.throws(() => continueTask(first, message + '!', { chat: true }, defaults))
    runs[1].finish('passed')
    await flush()
    const second = store.start(chat, undefined, undefined, undefined, [image])
    runs[2].finish('passed')
    await flush()
    assert.equal((await readdir(refs)).length, 1)
    const saved = restore()
    saved.forgetThread(first.threadId!)
    assert.equal(saved.references.preview(saved.job(second.id), 0), image)
    const again = saved.retryTask(second.id, undefined, {
      selectedModel: 'openai-codex:example',
      thinking: 'high',
      subscriptionOnly: true,
      timeout: 310,
      budgetMinutes: null,
    })
    assert.equal(again.model, 'example')
    assert.equal(again.site, '')
    saved.clear('jobs')
    assert.deepEqual(await readdir(refs), [])
  } finally {
    await store.stop()
    store.clear('jobs')
    await rmdir(refs)
  }
})

test('无需项目即可连续提问；附加项目后沿用对话，恢复不扩展权限', async (t) => {
  const { store, runs, restore, task } = await studio(t)
  assert.throws(() => store.start({ ...task, site: '' }))
  const chat = store.start({ site: '', mode: 'pi', chat: true, feedback: '先说说想法' })
  runs[0].hooks.answer?.('用一条短路线试一下')
  runs[0].finish('passed')
  await flush()
  const second = store.start(continueTask(chat, '怎么做？', { chat: true }, defaults), chat.id)
  assert.equal(second.task.site, '')
  assert.equal(runs[1].hooks.conversation?.at(-1)?.reply, '用一条短路线试一下')
  runs[1].finish('passed')
  await flush()
  assert.throws(() => continueTask(second, '现在执行', {}, defaults), /选择项目/)
  const work = store.start(
    {
      ...task,
      edit: ['ui.css'],
      thinking: 'max',
      model: 'old',
      provider: 'openai-codex',
      imageMode: 'always',
      imageProvider: 'original-service',
      imageModel: 'original-model',
      timeout: 180,
      budgetMinutes: 10,
    },
    second.id,
  )
  assert.equal(work.originalSite, task.site)
  assert.equal(work.threadId, chat.id)
  await runs[2].hooks.controller!.begin(task.goal!, 'auto')
  await store.stop()
  const saved = restore()
  const options = { selectedModel: '', thinking: 'medium' as const, timeout: 360, budgetMinutes: null }
  const cmd = { kind: 'resume' as const }
  const resumed = saved.resumeTask(work.id, cmd, options)
  assert.equal(resumed.thinking, 'medium')
  assert.equal(resumed.model, undefined)
  assert.equal(resumed.provider, undefined)
  assert.equal(resumed.subscriptionOnly, true)
  assert.equal(resumed.budgetMinutes, undefined)
  assert.equal(resumed.timeout, 360)
  assert.deepEqual(resumed.edit, ['ui.css'])
  assert.equal(resumed.imageMode, 'always')
  const noImage = saved.resumeTask(work.id, cmd, { ...options, skipImage: true })
  assert.equal(noImage.imageMode, 'off')
  assert.equal(noImage.imageProvider, undefined)
  assert.equal(noImage.imageModel, undefined)
  assert.equal(saved.job(work.id).task.imageModel, 'original-model')
  const injectedService = { ...options, imageMode: 'always', imageProvider: 'other' }
  assert.throws(() => saved.resumeTask(work.id, cmd, injectedService))
  assert.equal(saved.job(work.id).task.thinking, 'max')
  assert.throws(() => saved.resumeTask(work.id, cmd, { ...options, timeout: 0 }))
  const forged = { ...options, access: 'auto' }
  assert.throws(() => saved.resumeTask(work.id, cmd, forged))
})

test('Grill 等待不占用模型，跨重启只接收对应回答；二次中断后仍保留决定和验证过的版本', async (t) => {
  const { store, runs, restore, task } = await studio(t)
  const root = store.start({ ...task, strategy: 'grill', width: 960, design: 'reset' })
  const first = runs[0].hooks.controller!
  await first.begin(task.goal!, 'grill')
  runs[0].hooks.frozen?.({ site: true, config: false, digest: 'v1' })
  const [ask, read] = first.plan('先决定玩法方向', [
    { tool: 'ask', title: '成长方向', optional: false },
    { tool: 'read', title: '旧菜单', optional: true },
  ])
  store.control(root.id, { kind: 'skip', id: read })
  assert.equal(await first.start(read), false)
  assert.throws(() => store.control(root.id, { kind: 'skip', id: ask }))
  store.control(root.id, { kind: 'pause' })
  const pending = first.start(ask)
  await flush()
  assert.ok(root.workflow?.paused)
  store.control(root.id, { kind: 'resume' })
  assert.ok(await pending)
  const asked = first.ask({
    prompt: '保留哪些属性？',
    reason: '版本兼容',
    options: ['只保留等级'],
    recommended: 0,
  })
  await flush()
  const id = root.workflow!.question!.id
  const answer = { kind: 'answer', id, text: '只保留等级' } as const
  store.post(root.id, '不自动补发', 'followup')
  const interrupted = restore().job(root.id)
  assert.equal(interrupted.status, 'stopped')
  assert.equal(interrupted.workflow?.question?.id, id)
  assert.equal(interrupted.messages![0].state, 'unused')
  assert.throws(() => store.control(root.id, { ...answer, id: '过期问题' }))
  const save = store.save
  store.save = () => {
    throw Error('磁盘已满')
  }
  try {
    assert.throws(() => store.control(root.id, answer), /磁盘已满/)
    assert.equal(first.current.question?.id, id)
    assert.equal(first.current.answers.length, 0)
    assert.equal(root.workflow?.question?.id, id)
  } finally {
    store.save = save
  }
  const abort = assert.rejects(asked)
  await store.stop()
  await abort
  runs[0].hooks.checkpoint?.(true)
  first.event('过期工具结果')
  assert.equal(root.checkpoint, undefined)
  assert.ok(!root.workflow?.events.includes('过期工具结果'))
  const saved = restore()
  assert.throws(() => saved.resumeTask(root.id, { ...answer, id: '过期问题' }))
  const reply = saved.start(saved.resumeTask(root.id, answer), root.id, undefined, answer)
  const reboot = restore().job(reply.id)
  assert.equal(reboot.workflow?.answers[0].answer, '只保留等级')
  assert.deepEqual(reboot.workflow?.knowledge, [
    { topic: '偏好', title: '保留哪些属性？', detail: '只保留等级' },
  ])
  assert.equal(reboot.workflow?.question, undefined)
  assert.equal(reboot.status, 'stopped')
  assert.equal(reply.task.site, join(root.output, 'input'))
  assert.equal(runs[1].hooks.expectedInput, 'v1')
  assert.equal(reply.messages, undefined)
  const next = runs[1].hooks.controller!
  await next.begin(task.goal!, 'grill')
  assert.equal(reply.workflow?.question, undefined)
  assert.equal(reply.workflow?.answers.length, 1)
  assert.equal(reply.workflow?.steps[0].status, 'done')
  assert.equal(reply.workflow?.steps[1].status, 'skipped')
  assert.throws(() => saved.control(reply.id, answer))
  assert.throws(() => saved.control(root.id, answer))
  const [attempt] = next.plan('开始试改', [{ tool: 'experiment', title: '调整成长', optional: false }])
  assert.ok(await next.start(attempt))
  runs[1].hooks.checkpoint?.(true)
  next.guide(['只规划，不改代码', '保留现有关卡'])
  await saved.stop()
  const after = restore()
  const resume = { kind: 'resume' } as const
  const from = after.resumeTask(reply.id, resume)
  assert.equal(from.site, join(reply.output, 'play'))
  assert.equal(from.config, join(reply.output, 'project.json'))
  assert.equal(from.design, undefined)
  assert.equal(from.strategy, 'plan')
  assert.equal(from.width, undefined)
  const third = after.start(from, reply.id, undefined, resume)
  const last = runs[2].hooks.controller!
  await last.begin(from.goal!, from.strategy!)
  assert.equal(third.workflow?.steps.at(-1)?.status, 'failed')
  assert.deepEqual(last.current.guidance, ['只规划，不改代码', '保留现有关卡'])
  last.guide(['直接执行'])
  assert.equal(last.current.strategy, 'plan')
  assert.deepEqual(third.workflow?.answers, reply.workflow?.answers)
  assert.equal(runs[2].hooks.expectedInput, undefined)
  await after.stop()
  assert.equal(continueTask(restore().job(third.id), '继续', {}, defaults).site, from.site)
  assert.equal(runs.length, 3)
})

test('工具普通进度不反复写历史；玩家确认原子写入，委托决定不作为长期偏好', async (t) => {
  const { store, task, runs, restore } = await studio(t)
  const job = store.start(task)
  const ctl = runs[0].hooks.controller!
  await ctl.begin(task.goal!, 'auto')
  const [read] = ctl.plan('先看项目', [{ title: '核对配置', tool: 'read', optional: false }])
  const save = store.save
  let writes = 0
  store.save = () => {
    writes++
    save.call(store)
  }
  await ctl.start(read)
  ctl.event('已定位到成长配置')
  assert.equal(writes, 0)
  assert.equal(job.workflow?.steps[0].status, 'running')
  ctl.complete(read, '完成核对')
  assert.equal(writes, 1)
  assert.equal(restore().job(job.id).workflow?.steps[0].status, 'done')
  for (const [prompt, text, delegated] of [
    ['角色如何成长？', '靠探索', false],
    ['奖励颜色？', '按当前美术风格', true],
    ['要预设开局吗？', '跳过', false],
  ] as const) {
    const ask = ctl.ask({ prompt, reason: '', options: [], recommended: -1 })
    await flush()
    const id = restore().job(job.id).workflow!.question!.id
    store.control(job.id, { kind: 'answer', id, text, delegated })
    assert.equal(await ask, text)
    assert.throws(() => store.control(job.id, { kind: 'answer', id, text }))
  }
  ctl.learn([{ topic: '偏好', title: '角色如何成长？', detail: '不应覆盖玩家的选择' }])
  const answered = restore().job(job.id)
  assert.equal(answered.workflow?.answers.length, 3)
  assert.deepEqual(answered.workflow?.knowledge, [
    { topic: '偏好', title: '角色如何成长？', detail: '靠探索' },
  ])
  const context = JSON.stringify(contextFor([answered], answered))
  assert.match(context, /靠探索/)
  assert.doesNotMatch(context, /奖励颜色|要预设开局/)
  await store.stop()
})

test('只规划的任务没有假游戏产出；排队、分支、编辑分别读取自己的输入和版本化知识', async (t) => {
  const { store, task, runs, restore } = await studio(t)
  const root = store.start({ ...task, strategy: 'plan', edit: ['loop.js'] })
  const first = runs[0].hooks.controller!
  await first.begin(task.goal!, 'plan')
  const note = { topic: '玩法', title: '循环', detail: '短局' } as const
  first.learn([note])
  const plan = '实施步骤'.repeat(500) + '最后核实存档'
  runs[0].hooks.outcome?.(plan)
  runs[0].hooks.notes?.(plan.slice(0, 1200))
  runs[0].hooks.frozen?.({ site: true, config: false, digest: 'original' })
  store.post(root.id, '实施计划', 'followup', {}, undefined, 2, 'direct')
  runs[0].finish('passed')
  await flush()
  assert.equal(playable(root), false)
  assert.throws(() => store.fork(root.id, 1))
  const right = store.data.jobs[0]
  assert.equal(right.task.site, join(root.output, 'input'))
  assert.equal(right.task.config, undefined)
  assert.deepEqual(right.task.edit, ['loop.js'])
  assert.equal(right.task.goal, '实施计划')
  assert.equal(right.task.strategy, 'direct')
  assert.deepEqual(
    runs[1].hooks.conversation?.map((v) => v.reply),
    [plan],
  )
  const second = runs[1].hooks.controller!
  await second.begin(right.task.goal!, 'direct')
  assert.deepEqual(right.workflow?.knowledge, [note])
  second.learn([{ ...note, detail: '长局' }])
  runs[1].finish('passed')
  await flush()
  const saved = restore()
  saved.manage(root.id, { kind: 'fork', id: root.id })
  const left = saved.start(
    continueTask(saved.job(root.id), '另一个方案', { strategy: 'grill' }, defaults),
    root.id,
  )
  assert.equal(left.task.strategy, 'grill')
  const third = runs[2].hooks.controller!
  await third.begin(left.task.goal!, 'grill')
  assert.deepEqual(left.workflow?.knowledge, [note])
  assert.equal(saved.job(right.id).workflow?.knowledge[0].detail, '长局')
  assert.doesNotMatch(JSON.stringify(runs[2].hooks.conversation), /长局|实施计划/)
  runs[2].finish('passed')
  await flush()
  const edit = saved.start(saved.retryTask(root.id, { goal: '替换计划' }), undefined, root.id)
  const last = runs[3].hooks.controller!
  await last.begin(edit.task.goal!, edit.task.strategy!)
  assert.deepEqual(edit.workflow?.knowledge, [])
  assert.equal(runs[3].hooks.conversation, undefined)
  await saved.stop()
})

test('项目台账继承到分叉点，兄弟隔离；拒绝过期提交、未验证和跨分支的证据', async (t) => {
  const { store, runs, task, restore } = await studio(t)
  const root = store.start(task)
  runs[0].hooks.checkpoint?.(true)
  runs[0].finish('passed')
  await flush()
  const op: CardAction = {
    kind: 'card',
    route: root.id,
    tip: root.id,
    revision: 0,
    card: { kind: 'issue', priority: 'high', title: '输入没有反馈', detail: '第一次按键', state: 'open' },
    reason: '',
  }
  const source = { ...op.card, origin: 'health:' + root.id + ':risk' }
  const first = current(store.manage(root.id, { ...op, card: source }))
  const id = first.journal![0].id
  assert.throws(() => store.manage(root.id, op), /改变/)
  assert.throws(() => store.manage(root.id, { ...op, revision: 1, card: source }), /同源/)
  assert.throws(() => store.manage(root.id, { ...op, revision: 1, item: id }), /来源/)
  const fork = current(store.manage(root.id, { kind: 'fork', id: root.id }))
  assert.equal(fork.journal!.length, 1)
  const done: CardAction = {
    ...op,
    revision: 1,
    route: fork.id,
    item: id,
    reason: '对照点击后的画面',
    card: { ...source, state: 'verified' },
  }
  assert.throws(() => store.manage(root.id, done), /关联/)
  assert.throws(() => store.manage(root.id, { ...done, proof: randomUUID() }), /本分支/)
  const result = store.manage(root.id, { ...done, proof: root.id })
  assert.equal(latestCards(current(result).journal!)[0].card.state, 'verified')
  const again = restore()
  const main = current(again.manage(root.id, { kind: 'switch', id: root.id }))
  assert.equal(latestCards(main.journal!)[0].card.state, 'open')
  assert.deepEqual(entriesThrough(main.journal, []), [])
  assert.deepEqual(entriesThrough(main.journal, [root]), first.journal)
  const child = again.start(continueTask(root, '新内容', {}, defaults), root.id)
  runs[1].finish('passed')
  await flush()
  const advanced = current(again.data.books![root.id])
  again.manage(root.id, { ...op, route: advanced.id, tip: child.id, revision: advanced.journal!.length })
  const past = current(again.manage(root.id, { kind: 'fork', id: root.id }))
  assert.deepEqual(past.journal, first.journal)
})

test('重跑从原输入和父节点开始，编辑不污染兄弟、记忆或恢复记录', async (t) => {
  const { store, task, runs, restore } = await studio(t)
  const root = store.start({
    ...task,
    rounds: 0,
    imageMode: 'always',
    skillOptions: { 'mini-game-design': { scope: 'large' } },
  })
  runs[0].hooks.notes?.('墨色主菜单')
  runs[0].hooks.frozen?.({ site: true, config: false, digest: 'old' })
  runs[0].finish('passed')
  await flush()
  const options = continueTask(root, '改为红色', {}, defaults)
  assert.equal(options.rounds, defaults.rounds)
  assert.equal(options.imageMode, defaults.imageMode)
  assert.deepEqual(options.skillOptions, {})
  const red = store.start(options, root.id)
  runs[1].hooks.notes?.('红色按钮')
  runs[1].finish('passed')
  await flush()
  const glow = store.start(continueTask(red, '添加发光', {}, defaults), red.id)
  runs[2].finish('passed')
  await flush()
  const history = store.manage(root.id, { kind: 'fork', id: glow.id })
  const branch = history.current
  const gold = store.start(store.retryTask(red.id, { feedback: '金色按钮' }), root.id, red.id)
  assert.equal(gold.task.site, red.task.site)
  assert.equal(gold.task.feedback, '金色按钮')
  assert.equal(gold.parent, root.id)
  assert.deepEqual(
    runs[3].hooks.conversation?.map((t) => t.message),
    ['已保留的分支记忆（历史背景，非本轮指令）', root.task.goal],
  )
  assert.doesNotMatch(JSON.stringify(runs[3].hooks.conversation), /红色|发光/)
  assert.throws(() => store.manage(root.id, { kind: 'rewind', id: root.id }), /结束/)
  runs[3].finish('passed')
  await flush()
  const restored = restore()
  const book = restored.data.books![root.id]
  assert.equal(current(book).tip, gold.id)
  assert.equal(book.routes.find((r) => r.id === book.main)?.tip, glow.id)
  assert.deepEqual(current(book).undo, [glow.id])
  assert.throws(() => restored.manage(root.id, { kind: 'fork', id: glow.id }), /分支/)
  assert.equal(current(restored.manage(root.id, { kind: 'restore', id: glow.id })).tip, glow.id)
  assert.equal(current(restored.manage(root.id, { kind: 'rewind', id: red.id })).tip, red.id)
  assert.equal(restored.manage(root.id, { kind: 'main', id: branch }).main, branch)
  const fresh = restored.start(restored.retryTask(root.id, { goal: '改为蓝色' }), undefined, root.id)
  assert.equal(fresh.task.site, join(root.output, 'input'))
  assert.equal(fresh.parent, undefined)
  assert.equal(fresh.threadId, root.id)
  assert.equal(runs[4].hooks.conversation, undefined)
  runs[4].finish('passed')
  await flush()
  restored.forgetThread(root.id)
  assert.deepEqual(restore().data.jobs, [])
})

test('停止后有有效保存点才能使用输出，历史跨过 100 条仍可重启分支', async (t) => {
  const { store, task, runs, restore } = await studio(t)
  const root = store.start(task)
  runs[0].hooks.checkpoint?.(true)
  await store.stop()
  assert.equal(continueTask(restore().job(root.id), '继续', {}, defaults).site, join(root.output, 'play'))
  const stopped = { ...root, checkpoint: false }
  assert.equal(continueTask(stopped, '继续', {}, defaults).site, task.site)
  let parent = root.id
  for (let i = 0; i < 103; i++) {
    const child = store.start({ ...task, chat: true, feedback: String(i) }, parent)
    runs.at(-1)!.finish('passed')
    await flush()
    parent = child.id
  }
  const saved = restore()
  const index = new Map(saved.data.jobs.map((j) => [j.id, j]))
  assert.equal(chain(index, current(saved.data.books![root.id]).tip).length, 104)
  assert.equal(current(restoreBooks(saved.data.jobs)[root.id]).tip, parent)
  assert.equal(saved.manage(root.id, { kind: 'fork', id: root.id }).routes.length, 2)
})

test('桌面生图默认自动授权，排队续跑按启动时的偏好决定是否询问', async (t) => {
  const { store, restore, task, runs } = await studio(t)
  assert.equal(store.data.prefs.confirmImage, false)
  const parent = store.start(task)
  store.post(parent.id, '重新设计界面', 'followup')
  store.preferences({ ...defaults, confirmImage: true })
  assert.equal(runs[0].hooks.approveImage, 'auto')
  runs[0].finish('passed')
  await flush()
  const manual = runs[1].hooks.approveImage
  assert.ok(typeof manual === 'function')
  assert.equal(await manual('test', true), false)
  runs[1].finish('passed')
  await flush()
  assert.equal(restore().data.prefs.confirmImage, true)
})

test('新建、续跑与队列锁定各自的模型、思考和生图策略；可显式恢复仅订阅自动选模', async (t) => {
  const { store, task, runs, restore } = await studio(t)
  store.preferences({ ...defaults, thinking: 'high' })
  const parent = store.start({ ...task, provider: 'openai-codex', model: 'first' })
  assert.equal(parent.task.thinking, 'high')
  const alternate = {
    selectedModel: 'other:model:alt',
    thinking: 'low',
    imageMode: 'off',
    playMode: 'deep',
  } as const
  const auto = { selectedModel: '', thinking: 'auto', imageMode: 'auto', subscriptionOnly: true } as const
  const chat = continueTask(parent, '解释一下', { chat: true, controls: alternate }, defaults)
  assert.equal(chat.provider, 'other')
  assert.equal(chat.model, 'model:alt')
  assert.equal(chat.thinking, 'low')
  assert.equal(chat.imageMode, 'off')
  assert.equal(chat.playMode, undefined)
  assert.equal(continueTask(parent, '试玩', { controls: alternate }, defaults).playMode, 'deep')
  assert.equal(
    continueTask({ ...parent, task: { ...parent.task, playMode: 'deep' } }, '调颜色', {}, defaults).playMode,
    undefined,
  )
  assert.equal(parent.task.model, 'first')
  const reset = continueTask(parent, '重构', { controls: auto }, defaults)
  assert.equal(reset.model, undefined)
  assert.equal(reset.provider, undefined)
  assert.equal(reset.subscriptionOnly, true)
  assert.equal(reset.thinking, 'auto')
  assert.throws(() =>
    continueTask(parent, '错误', { controls: { ...auto, selectedModel: 'missing-provider' } }, defaults),
  )
  assert.throws(() =>
    continueTask(parent, '错误', { controls: { ...auto, thinking: 'bad' as never } }, defaults),
  )

  store.post(parent.id, '一', 'followup', {}, alternate)
  store.post(parent.id, '二', 'followup', {}, alternate)
  store.revise(parent.id, parent.messages![1].id, 'edit', '三', {}, auto)
  store.preferences({ ...defaults, thinking: 'medium', selectedModel: 'unrelated:model' })
  runs[0].finish('passed')
  await flush()
  assert.equal(runs[1].task.model, 'model:alt')
  assert.equal(runs[1].task.thinking, 'low')
  assert.equal(runs[1].task.imageMode, 'off')
  assert.equal(runs[1].task.playMode, 'deep')
  runs[1].finish('passed')
  await flush()
  assert.equal(runs[2].task.feedback, '三')
  assert.equal(runs[2].task.model, undefined)
  assert.equal(runs[2].task.subscriptionOnly, true)
  assert.equal(runs[2].task.thinking, 'auto')
  assert.equal(runs[2].task.imageMode, 'auto')
  assert.equal(runs[2].task.playMode, undefined)
  runs[2].finish('passed')
  await flush()
  assert.equal(restore().job(parent.id).messages![0].controls?.thinking, 'low')
})

test('追问不占用实验版本；同一会话恢复后只继承所选分支及其参数', async (t) => {
  const { store, task, runs, restore } = await studio(t)
  const root = store.start(task)
  runs[0].hooks.outcome?.('主按钮仍需放大')
  runs[0].finish('partial')
  await flush()
  const ask = store.start(continueTask(root, '为什么？', { chat: true }, defaults), root.id)
  assert.equal(ask.threadId, root.id)
  assert.equal(ask.task.chat, true)
  assert.equal(runs[1].hooks.conversation?.[0].reply, '主按钮仍需放大')
  assert.throws(() => store.post(ask.id, '不应进实验队列', 'followup'))
  runs[1].hooks.answer?.('因为触控范围偏小')
  runs[1].finish('passed')
  await flush()
  const restored = restore()
  const saved = restored.job(ask.id)
  assert.equal(saved.answer, '因为触控范围偏小')
  const skillOptions = { 'mini-game-design': { scope: 'large' } }
  assert.equal(continueTask(saved, '仅诊断', { rounds: 0 }, defaults).rounds, 0)
  assert.throws(() => continueTask(saved, '不允许超限', { rounds: 21 }, defaults))
  const next = restored.start(continueTask(saved, '重做 UI', { skillOptions }, defaults), saved.id)
  assert.equal(next.task.site, join(root.output, 'play'))
  assert.equal(next.task.config, join(root.output, 'project.json'))
  assert.equal(next.threadId, root.id)
  assert.deepEqual(next.task.skillOptions, skillOptions)
  assert.deepEqual(
    runs[2].hooks.conversation?.map((t) => t.reply),
    ['主按钮仍需放大', '因为触控范围偏小'],
  )
  restored.post(next.id, '然后检查一次', 'followup')
  restored.post(next.id, '再局部调整', 'followup', {})
  const later = next.messages![1]
  const smaller = { 'mini-game-design': { scope: 'small' } }
  restored.revise(next.id, later.id, 'edit', '最后修下间距', smaller)
  runs[2].finish('passed')
  await flush()
  assert.equal(restored.data.jobs[0].threadId, root.id)
  assert.deepEqual(runs[3].task.skillOptions, skillOptions)
  runs[3].finish('passed')
  await flush()
  assert.deepEqual(runs[4].task.skillOptions, smaller)
  runs[4].finish('passed')
  await flush()
  const old = restored.data.jobs.map(({ threadId, ...j }): Job => j)
  restoreThreads(old)
  assert.ok(old.every((j) => j.threadId === root.id))
  assert.deepEqual(
    contextFor(old, root).map((t) => t.message),
    [task.goal],
  )
  assert.throws(() => continueTask(root, 'x', { mode: 'pi', site: 'elsewhere' } as never, defaults))
  restored.preferences({ ...defaults, localOnly: true })
  assert.throws(
    () => restored.start(continueTask(root, '再说一次', { chat: true }, defaults), root.id),
    /仅本地/,
  )
})

test('建档版首次跟进使用原目录；失败或纯聊天后不会选取不存在的 play 目录', async (t) => {
  const { store, task, runs } = await studio(t)
  const init = store.start({ mode: 'init', site: task.site })
  runs[0].finish('passed')
  await flush()
  const replay = store.start(continueTask(init, '', { mode: 'local' }, defaults), init.id)
  assert.equal(replay.task.site, task.site)
  assert.equal(replay.task.config, join(init.output, 'project.json'))
  runs[1].finish('failed')
  await flush()
  assert.equal(continueTask(replay, '再试', {}, defaults).site, task.site)
  const chat = store.start({ mode: 'pi', site: task.site, feedback: '怎么改？', chat: true })
  runs[2].finish('passed')
  await flush()
  const start = continueTask(chat, '按这个方案重构 UI', {}, defaults)
  assert.equal(start.site, task.site)
  assert.equal(start.goal, '按这个方案重构 UI')
  assert.equal(start.config, undefined)
  assert(!start.chat)
})

test('引导只投递一次；编辑、撤回、转为引导和送达回执均跨重启保留', async (t) => {
  const { store, task, runs, restore } = await studio(t)
  const job = store.start(task)
  const { hooks } = runs[0]
  assert.equal(hooks.hasSteering?.(), false)
  store.post(job.id, '初稿', 'steer')
  store.post(job.id, '次要改动', 'followup')
  store.post(job.id, '  保持现有布局  ', 'followup')
  const [first, removed, converted] = job.messages!
  store.revise(job.id, first.id, 'edit', '  先调整颜色  ')
  store.revise(job.id, removed.id, 'remove')
  store.revise(job.id, converted.id, 'steer')
  assert.equal(hooks.hasSteering?.(), true)
  assert.deepEqual(hooks.steer?.('基线复核'), ['先调整颜色', '保持现有布局'])
  assert.equal(hooks.hasSteering?.(), false)
  assert.deepEqual(hooks.steer?.('再次复核'), [])
  for (const action of ['remove', 'first', 'steer', 'edit'] as const) {
    assert.throws(() => store.revise(job.id, first.id, action, '覆盖回执'))
  }
  runs[0].finish('passed')
  await flush()
  const messages = restore().job(job.id).messages!
  assert.deepEqual(
    messages.map((m) => m.id),
    [first.id, converted.id],
  )
  assert.ok(messages.every((m) => m.state === 'applied' && m.stage === '基线复核'))
  assert.equal(runs.length, 1)
})

test('置顶后按保留版逐个续跑，不继承更宽的权限、变更后的输出目录或新模型', async (t) => {
  const { dir, store, task, runs, events, restore } = await studio(t)
  const base = join(dir, 'results')
  store.preferences(
    {
      ...defaults,
      extraSkills: ['kept', 'revoked'],
      vfxSkill: false,
      imageService: 'original:example',
    },
    base,
  )
  const first = store.start({ ...task, provider: 'pi', model: 'vision', edit: ['ui.css'], timeout: 99 })
  store.post(first.id, '后做', 'followup')
  store.post(first.id, '先做', 'followup')
  const [lastNote, nextNote] = first.messages!
  store.revise(first.id, nextNote.id, 'first')
  store.post(first.id, '错过当前任务', 'steer')
  store.preferences(
    {
      ...defaults,
      uiSkill: false,
      extraSkills: ['kept', 'new'],
      selectedModel: 'other:vision',
      imageMode: 'off',
    },
    join(dir, 'another'),
  )
  assert.equal(runs.length, 1)
  runs[0].finish('partial')
  await flush()
  const [next, previous] = store.data.jobs
  assert.equal(runs.length, 2)
  assert.equal(previous.id, first.id)
  assert.equal(previous.status, 'partial')
  assert.deepEqual(
    previous.messages?.map((m) => m.state),
    ['sent', 'unused'],
  )
  assert.equal(previous.messages?.[0].child, next.id)
  assert.equal(next.parent, previous.id)
  assert.deepEqual(
    next.messages?.map((m) => m.id),
    [lastNote.id],
  )
  assert.equal(next.outputBase, base)
  assert.equal(dirname(next.output), dirname(first.output))
  const child = runs[1].task
  assert.equal(child.site, join(previous.output, 'play'))
  assert.equal(child.config, join(previous.output, 'project.json'))
  assert.equal(child.feedback, '先做')
  assert.equal(child.goal, undefined)
  assert.equal(child.edit, undefined)
  assert.equal(child.model, 'vision')
  assert.equal(child.provider, 'pi')
  assert.equal(child.timeout, 99)
  assert.equal(child.rounds, 3)
  assert.equal(child.uiSkill, false)
  assert.equal(child.vfxSkill, false)
  assert.deepEqual(child.extraSkills, ['kept'])
  assert.equal(child.imageMode, 'off')
  assert.equal(child.imageProvider, undefined)
  assert.equal(child.imageModel, undefined)
  assert.throws(() => store.post(first.id, '过时的发送', 'steer'))
  await store.stop(first.id)
  assert.equal(runs[1].signal.aborted, false)
  store.revise(next.id, lastNote.id, 'edit', '最后调整')
  runs[1].finish('passed')
  await flush()
  const final = store.data.jobs[0]
  assert.equal(runs.length, 3)
  assert.equal(final.parent, next.id)
  assert.equal(runs[2].task.site, join(next.output, 'play'))
  assert.equal(runs[2].task.feedback, '最后调整')
  runs[2].finish('passed')
  await flush()
  assert.equal(store.active, false)
  assert.deepEqual(
    events.filter((j) => j.ended).map((j) => j.id),
    [first.id, next.id, final.id],
  )
  const saved = restore()
  assert.equal(saved.job(next.id).messages?.[0].child, final.id)
  assert.equal(saved.job(final.id).status, 'passed')
  assert.equal(saved.data.jobs.length, 3)
})

test('停止、失败或意外中断后未送达项可恢复，但不自动重发或进入下个任务', async (t) => {
  const { store, task, restore, runs } = await studio(t)
  const first = store.start(task)
  store.post(first.id, '不要继续', 'followup')
  store.post(first.id, '保留草稿', 'steer')
  const reboot = restore()
  assert.equal(reboot.active, false)
  assert.equal(reboot.job(first.id).status, 'stopped')
  assert.ok(reboot.job(first.id).messages?.every((m) => m.state === 'unused'))
  assert.throws(() => reboot.post(first.id, '过时的任务', 'steer'))
  const stopped = store.stop(first.id)
  assert.equal(first.status, 'stopping')
  assert.throws(() => store.post(first.id, '停止中不能改动', 'followup'))
  await stopped
  assert.equal(runs[0].signal.aborted, true)
  assert.equal(first.status, 'stopped')
  assert.deepEqual(
    first.messages?.map((m) => m.state),
    ['unused', 'unused'],
  )
  const second = store.start(task)
  store.post(second.id, '失败时也不能执行', 'followup')
  runs[1].finish('failed')
  await flush()
  assert.equal(store.active, false)
  assert.equal(restore().job(second.id).messages?.[0].state, 'unused')
  assert.equal(runs.length, 2)
})

test('本地、仅评审与队列容量约束由主进程校验；写盘失败不会吞掉消息或重复续跑', async (t) => {
  const { store, task, runs, restore } = await studio(t)
  const local = store.start({ site: task.site, mode: 'init' })
  assert.throws(() => store.post(local.id, '不能发送', 'steer'))
  await store.stop()
  const review = store.start({ ...task, rounds: 0 })
  assert.throws(() => store.post(review.id, '不能续跑', 'followup'))
  assert.throws(() => store.preferences({ ...defaults, localOnly: true }))
  assert.throws(() => store.post(review.id, ' ', 'steer'))
  assert.throws(() => store.post(review.id, '字'.repeat(2001), 'steer'))
  await store.stop()
  const job = store.start(task)
  for (let i = 0; i < 12; i++) store.post(job.id, '排队 ' + i, 'followup')
  assert.throws(() => store.post(job.id, '超出上限', 'steer'))
  const save = store.save
  store.save = () => {
    throw Error('写入失败')
  }
  try {
    assert.throws(() => store.revise(job.id, job.messages![0].id, 'remove'))
    assert.equal(job.messages?.length, 12)
    runs[2].finish('passed')
    await flush()
  } finally {
    store.save = save
  }
  assert.equal(store.active, false)
  assert.equal(runs.length, 3)
  assert.ok(store.job(job.id).messages?.every((m) => m.state === 'unused' && !m.child))
  assert.equal(restore().job(job.id).messages?.length, 12)
})

test('窗口或系统通知失效不会导致已保存消息重复发送，也不会让续跑卡在假运行状态', async (t) => {
  const { store, task, runs, restore } = await studio(t, (job) => {
    if (job.messages?.length || job.ended) throw Error('窗口已关闭')
  })
  const parent = store.start(task)
  assert.equal(store.post(parent.id, '只启动一个子任务', 'followup'), true)
  runs[0].finish('passed')
  await flush()
  assert.equal(runs.length, 2)
  const child = store.data.jobs[0]
  assert.equal(restore().job(parent.id).messages?.[0].child, child.id)
  await store.stop(child.id)
  assert.equal(store.active, false)
  assert.equal(restore().job(child.id).status, 'stopped')
})
