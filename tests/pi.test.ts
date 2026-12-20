import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  fauxThinking,
  fauxText,
  InMemoryCredentialStore,
} from '@earendil-works/pi-ai'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { z } from 'zod'
import { DiscoverySchema, ViewSchema } from '../src/browser/index.js'
import { ProjectSchema, type Evidence } from '../src/core/contracts.js'
import {
  createClient,
  ModelFailure,
  resolveThinking,
  selectModel,
  submit,
  type Ask,
} from '../src/pi/client.js'
import { session } from '../src/storage/runtime.js'
import { policies } from '../src/storage/policy.js'
import { ResponseWatch, firstResponseSeconds, type ModelProgress } from '../src/pi/progress.js'
import { imageCatalog } from '../src/pi/concept.js'
import { PiModel } from '../src/pi/index.js'
import { parseHostRequest } from '../src/pi/antigravity-stream.js'
import { review } from '../src/pi/review.js'
import { decide } from '../src/core/review.js'

test('收尾使用最终收据与当前分支记忆，不传入画面、技能或其他工具', async () => {
  let calls = 0
  const ask: Ask = async (schema, _instruction, data, images) => {
    calls++
    assert.deepEqual(Object.keys(data).sort(), ['conversation', 'receipt'])
    assert.deepEqual(images, [])
    return schema.parse({ reply: '没有保留改动。', notes: '避免重复提高亮度。' })
  }
  const model = new PiModel({ skillsRoot: 'absent' }, ask)
  const result = await model.summarize({ changes: { files: [] } })
  assert.equal(calls, 1)
  assert.equal(result.reply, '没有保留改动。')
  assert.equal(result.notes, '避免重复提高亮度。')
})

test('automatic Pi selection never spends an API key or switches an explicit provider', () => {
  const model = createFauxCore({ models: [{ id: 'v', input: ['text', 'image'] }] }).getModel()
  const api = { ...model, provider: 'openai' },
    subscription = { ...model, provider: 'openai-codex' }
  const catalog = {
    getAvailableSnapshot: () => [api, subscription],
    isUsingSubscription: (id: string) => id === subscription.provider,
  }
  assert.equal(selectModel(catalog, {}), subscription)
  assert.equal(selectModel(catalog, { provider: 'openai' }), api)
  assert.throws(() => selectModel(catalog, { provider: 'openai', subscriptionOnly: true }), /计费/)
  assert.throws(() => selectModel(catalog, { model: 'not-listed' }))
  assert.throws(() => selectModel({ ...catalog, isUsingSubscription: () => false }, {}))
})

test('Antigravity requires an explicit selection; a matching Gemini API model is not a fallback', () => {
  const model = createFauxCore({ models: [{ id: 'gemini-test', input: ['text', 'image'] }] }).getModel()
  const api = { ...model, provider: 'google' }
  const plan = { ...model, provider: 'antigravity' }
  const catalog = {
    getAvailableSnapshot: () => [api, plan],
    isUsingSubscription: (provider: string) => provider === plan.provider,
  }
  const selection = { provider: plan.provider, model: plan.id, subscriptionOnly: true }
  assert.throws(() => selectModel(catalog, {}))
  assert.equal(selectModel(catalog, selection), plan)
  assert.throws(() => selectModel({ ...catalog, getAvailableSnapshot: () => [api] }, selection))
  assert.throws(() => selectModel(catalog, { ...selection, provider: 'google' }), /计费/)
})

test('ACP accepts only a single declared host request, never extra commands or tools from another step', () => {
  const declared = [{ name: 'submit_result' }]
  const payload = '{"tool":"submit_result","arguments":{"sum":23}}'
  assert.deepEqual(parseHostRequest(payload, declared)?.arguments, { sum: 23 })
  for (const text of [
    payload + payload,
    payload.replace('submit_result', 'read_skill'),
    payload.replace('submit_result', 'run_command'),
    payload.replace('{"sum":23}', '[]'),
    payload.replace('{"sum":23}', '{"sum":23},"extra":true'),
    '解释：' + payload,
  ])
    assert.equal(parseHostRequest(text, declared), undefined)
})

test('思考档位尊重模型能力，并由 Pi Agent 实际传给推理流', async () => {
  const faux = createFauxCore({ tokensPerSecond: Infinity })
  const model = { ...faux.getModel(), reasoning: true, thinkingLevelMap: { off: null, xhigh: 'xhigh' } }
  assert.equal(resolveThinking(model), 'medium')
  assert.equal(resolveThinking({ ...model, thinkingLevelMap: { minimal: 'low' } }, 'minimal'), 'low')
  assert.equal(resolveThinking({ ...model, reasoning: false }), 'off')
  assert.throws(() => resolveThinking(model, 'off'), /不支持/)
  assert.throws(() => resolveThinking(model, 'max'), /不支持/)
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('submit_result', { answer: 'ok' }), { stopReason: 'toolUse' }),
  ])
  const seen: unknown[] = []
  const result = await submit(
    model,
    (model, context, options) => {
      seen.push(options?.reasoning)
      return faux.streamSimple(model, context, options)
    },
    new AbortController().signal,
    z.strictObject({ answer: z.string() }),
    'check',
    {},
    [],
    undefined,
    resolveThinking(model, 'xhigh'),
  )
  assert.equal(result.answer, 'ok')
  assert.deepEqual(seen, ['xhigh'])
})

test('concept generation respects model choice, independent evidence and per-image approval', async (t) => {
  const optOut = new PiModel(
    { skillsRoot: 'absent' },
    async () => assert.fail('unexpected vision call'),
    async () => assert.fail('unexpected account access'),
  )
  assert.equal(await optOut.concept(project, 'unused', 'unused'), null)

  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  })
  const fake = fauxProvider({ provider: 'gameevolve-test' })
  const calls: string[][] = []
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  runtime.registerNativeProvider({
    ...fake.provider,
    getAllModels: () =>
      ['text-only', 'reference'].map((id) => ({
        ...fake.getModel(),
        id,
        type: 'image',
        input: id === 'text-only' ? ['text'] : ['text', 'image'],
        output: ['image'],
      })),
    async generateImages(model, context) {
      calls.push([model.id, ...context.input.map((c) => c.type)])
      return {
        api: model.api,
        provider: model.provider,
        model: model.id,
        stopReason: 'stop',
        output: [{ type: 'image', mimeType: 'image/png', data: png }],
        timestamp: Date.now(),
      }
    },
  })
  assert.deepEqual(
    (await imageCatalog(runtime, fake.provider.id)).map((m) => m.id),
    ['text-only', 'reference'],
  )
  for (const scenario of ['text-only', 'reference', 'missing', 'revise', 'cancel', 'auto']) {
    const revise = scenario === 'revise' || scenario === 'cancel' || scenario === 'auto'
    const imageModel = revise ? 'reference' : scenario
    const logs: string[] = []
    const initial = calls.length
    const approvals: (string | undefined)[] = []
    const dir = join(await realpath(tmpdir()), 'codex-' + randomUUID())
    await mkdir(dir)
    t.after(async () => {
      assert.equal(await realpath(dir), dir)
      for (const file of await readdir(dir)) {
        assert.ok(
          ['start.png', 'concept.json', 'concept.png', 'concept-2.png', 'concept-first.json'].includes(file),
        )
        await unlink(join(dir, file))
      }
      await rmdir(dir)
    })
    const start = join(dir, 'start.png')
    await writeFile(
      start,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    )
    const ask: Ask = async (schema, _, data, files) => {
      if ('skill' in data) {
        if (calls.length > initial)
          assert.ok('problems' in data && JSON.stringify(data.problems).includes('缺少资源'))
        assert.deepEqual(files, [start])
        if (imageModel === 'text-only') {
          assert.doesNotMatch(String(data.skill), /mini-game-design|combat-feedback/)
          assert.match(String(data.skill), /风格卡/)
        } else assert.match(String(data.skill), /mini-game-design/)
        return schema.parse({ prompt: 'full frame prompt' })
      }
      const corrected = calls.length - initial === 2
      assert.deepEqual(files, [start, join(dir, corrected ? 'concept-2.png' : 'concept.png')])
      assert.doesNotMatch(JSON.stringify(data), /full frame prompt/)
      const pass = { verdict: 'pass', evidence: '主按钮位置不变' }
      return schema.parse({
        identity: pass,
        composition: pass,
        legibility: pass,
        style: pass,
        feasibility:
          imageModel === 'text-only' || corrected ? pass : { verdict: 'unknown', evidence: '缺少资源' },
      })
    }
    const model = new PiModel(
      {
        skillsRoot: imageModel === 'text-only' ? 'absent' : resolve('skills'),
        uiSkill: imageModel !== 'text-only',
        imageModel,
        imageProvider: fake.provider.id,
        log: (line) => logs.push(line),
        approveImage:
          scenario === 'auto'
            ? 'auto'
            : revise
              ? async (_service, _sub, correction) => {
                  approvals.push(correction)
                  return !correction || scenario !== 'cancel'
                }
              : undefined,
      },
      ask,
      async () => runtime,
    )
    const image = await model.concept({ ...project, goal: '$mini-game-design ' + project.goal }, dir, start)
    const report = JSON.parse(await readFile(join(dir, 'concept.json'), 'utf8'))
    assert.equal(image, imageModel === 'text-only' ? 'concept.png' : null)
    assert.equal(report.accepted, !!image)
    if (scenario === 'auto') {
      assert.deepEqual(approvals, [])
      assert.doesNotMatch(logs.join('\n'), /等待确认/)
      assert.equal(calls.length - initial, 2)
      assert.match(logs.join('\n'), /自动修正/)
    } else if (revise) assert.deepEqual(approvals, [undefined, '现有资源可落地性：缺少资源'])
    assert.equal(
      report.image,
      imageModel === 'missing'
        ? null
        : scenario === 'revise' || scenario === 'auto'
          ? 'concept-2.png'
          : 'concept.png',
    )
    if (scenario === 'revise' || scenario === 'auto') {
      assert.match(report.negatives.join(' '), /已否决/)
      assert.equal(JSON.parse(await readFile(join(dir, 'concept-first.json'), 'utf8')).accepted, false)
    }
    if (!image) assert.ok(report.negatives.length > 0)
  }
  assert.deepEqual(calls, [
    ['text-only', 'text'],
    ['reference', 'text', 'image'],
    ['reference', 'text', 'image'],
    ['reference', 'text', 'image'],
    ['reference', 'text', 'image'],
    ['reference', 'text', 'image'],
    ['reference', 'text', 'image'],
  ])
})

test('模型只按连续无响应时长中止；长回复逐步显示，不转发推理和工具参数', async () => {
  assert.equal(firstResponseSeconds(180, 'max'), 540)
  assert.equal(firstResponseSeconds(180, 'medium'), 180)
  assert.equal(firstResponseSeconds(1500, 'xhigh'), 3600)
  const events: ModelProgress[] = []
  const watch = new ResponseWatch(1, 'answer', (e) => e && events.push(e))
  const faux = createFauxCore({ tokensPerSecond: 25, tokenSize: { min: 1, max: 1 } })
  const answer = '这是对用户可见的回答。'.repeat(20)
  faux.setResponses([
    fauxAssistantMessage(
      [fauxThinking('private-thinking'), fauxToolCall('submit_result', { answer, note: 'hidden-field' })],
      { stopReason: 'toolUse' },
    ),
  ])
  try {
    const begin = performance.now()
    const result = await submit(
      faux.getModel(),
      faux.streamSimple,
      watch.signal,
      z.strictObject({ answer: z.string(), note: z.string() }),
      'check',
      {},
      [],
      undefined,
      'off',
      watch,
    )
    assert.ok(performance.now() - begin > 1000)
    assert.equal(result.answer, answer)
    assert.ok(events.some((e) => e.reply && e.reply.length < answer.length && answer.startsWith(e.reply)))
    assert.equal(events.at(-1)?.reply, answer)
    assert.doesNotMatch(JSON.stringify(events), /private-thinking|hidden-field|submit_result/)
  } finally {
    watch.close()
  }
})

test('聊天接受模型直接回复，推理不公开；修改任务仍必须提交通过验证的结果', async () => {
  const faux = createFauxCore({ tokensPerSecond: Infinity })
  const direct = fauxAssistantMessage([fauxThinking('private-thinking'), fauxText('先试一次短跳。')])
  faux.setResponses([direct, direct])
  const history: ModelProgress[] = []
  const schema = z.strictObject({ answer: z.string() })
  const watch = new ResponseWatch(2, 'answer', (e) => e && history.push(e))
  try {
    const reply = await submit(
      faux.getModel(),
      faux.streamSimple,
      watch.signal,
      schema,
      'check',
      {},
      [],
      undefined,
      'off',
      watch,
    )
    assert.equal(reply.answer, '先试一次短跳。')
    assert.equal(history.at(-1)?.reply, reply.answer)
    assert.doesNotMatch(JSON.stringify(history), /private-thinking/)
    await assert.rejects(
      submit(faux.getModel(), faux.streamSimple, watch.signal, schema, 'check', {}, []),
      /结构化/,
    )
  } finally {
    watch.close()
  }
})

test('卡住的流也能停止；超时、总预算和用户取消彼此独立', async () => {
  const faux = createFauxCore({ tokensPerSecond: Infinity })
  const never = () => new Promise<never>(() => {})
  const parent = new AbortController()
  for (const [create, error, stop] of [
    [() => new ResponseWatch(0.08), /秒没有回应/, undefined],
    [() => new ResponseWatch(5, undefined, undefined, undefined, 70), /时间已用完/, undefined],
    [
      () => new ResponseWatch(5, undefined, undefined, parent.signal),
      /用户已停止/,
      () => parent.abort(Error('用户已停止')),
    ],
  ] as const) {
    const watch = create()
    try {
      const request = submit(
        faux.getModel(),
        never,
        watch.signal,
        z.object({}),
        'check',
        {},
        [],
        undefined,
        'off',
        watch,
      )
      stop?.()
      await assert.rejects(request, error)
    } finally {
      watch.close()
    }
  }
})

test('短暂断线只在订阅内重发一次；拒绝、计费账号、停止和调用上限不自动重发', async () => {
  const f = createFauxCore({
    provider: 'openai-codex',
    models: [{ id: 'test', name: '测试', input: ['text', 'image'] }],
    tokensPerSecond: Infinity,
  })
  let subscribed = true
  const connect = async () =>
    ({
      getAvailableSnapshot: () => [f.getModel()],
      isUsingSubscription: () => subscribed,
      streamSimple: f.streamSimple,
      settleCredentialWrites: async () => {},
    }) as unknown as ModelRuntime
  const fail = (message: string) => fauxAssistantMessage('', { stopReason: 'error', errorMessage: message })
  const success = fauxAssistantMessage(fauxToolCall('submit_result', { value: 1 }), { stopReason: 'toolUse' })
  const invoke = (cancel?: AbortController, editing = false) =>
    createClient(
      {
        skillsRoot: 'absent',
        provider: 'openai-codex',
        signal: cancel?.signal,
        log: (text) => {
          if (text.includes('重新连接')) cancel?.abort(Error('用户已停止'))
        },
      },
      undefined,
      connect,
    )(
      z.strictObject({ value: z.number() }),
      'test',
      { remainingDecisions: 3, ...(editing ? { partialFiles: {} } : {}) },
      [],
    )
  f.setResponses([fail('502 network failed'), success])
  assert.deepEqual(await invoke(), { value: 1 })
  assert.equal(f.state.callCount, 2)
  f.setResponses([fail('401 access denied'), success])
  await assert.rejects(invoke(), /重新登录/)
  assert.equal(f.getPendingResponseCount(), 1)
  f.setResponses([fail('413 Request too large'), success])
  await assert.rejects(invoke(), (e) => e instanceof ModelFailure && e.kind === 'context' && e.compact)
  f.setResponses([fail('The operation was aborted due to timeout'), success])
  await assert.rejects(
    invoke(undefined, true),
    (e) => e instanceof ModelFailure && e.kind === 'transient' && e.compact,
  )
  assert.equal(f.getPendingResponseCount(), 1)
  const resized = createClient({ skillsRoot: 'absent', provider: 'openai-codex' }, undefined, connect)
  const schema = z.strictObject({ value: z.number() })
  f.setResponses([fail('413 Request too large'), fail('network disconnected'), success])
  await assert.rejects(
    resized(schema, 'test', { remainingDecisions: 3 }, []),
    (e) => e instanceof ModelFailure && e.compact,
  )
  await assert.rejects(resized(schema, 'test', { remainingDecisions: 3, compact: 'short' }, []), /连接中断/)
  assert.equal(f.getPendingResponseCount(), 1)
  f.setResponses([fail('network disconnected'), success])
  await assert.rejects(invoke(new AbortController()), /用户已停止/)
  assert.equal(f.getPendingResponseCount(), 1)
  let remaining = 1
  f.setResponses([fail('network connection'), success])
  await session.run(
    {
      origin: 'test',
      policy: policies.parse({ maxCalls: 1 }),
      consume: () => {
        remaining--
      },
      remaining: () => remaining,
    },
    async () => {
      await assert.rejects(invoke(), /连接中断/)
      assert.equal(remaining, 0)
    },
  )
  assert.equal(f.getPendingResponseCount(), 1)
  subscribed = false
  f.setResponses([fail('network connection'), success])
  await assert.rejects(invoke(), /连接中断/)
  assert.equal(f.getPendingResponseCount(), 1)
})

test('real Pi Agent receives just the submit tool, corrects invalid output once, and honors cancellation', async () => {
  const faux = createFauxCore({ tokensPerSecond: Infinity })
  const answer = (result: string) =>
    fauxAssistantMessage(fauxToolCall('submit_result', { result }), { stopReason: 'toolUse' })
  const schema = z.strictObject({ result: z.literal('valid') })
  const run = (signal: AbortSignal) =>
    submit(faux.getModel(), faux.streamSimple, signal, schema, 'check', {}, [])
  faux.setResponses([
    (context) => {
      const system = context.messages[0]
      assert.equal(system.role, 'system')
      assert.deepEqual(
        system.toolsAdded?.map((tool) => tool.name),
        ['submit_result'],
      )
      return answer('bad')
    },
    answer('valid'),
  ])
  assert.deepEqual(await run(AbortSignal.timeout(5000)), { result: 'valid' })
  await assert.rejects(run(AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(faux.state.callCount, 2)
  faux.setResponses([answer('bad'), answer('bad'), answer('valid')])
  await assert.rejects(run(AbortSignal.timeout(5000)), /结构化/)
  assert.equal(faux.getPendingResponseCount(), 1)
})

function evidence(name: string): Evidence {
  return {
    issues: [],
    errors: [],
    visual: {},
    captures: [
      {
        scenario: 'main',
        duration_ms: 0,
        errors: [],
        video: null,
        timing_ms: null,
        frames: [
          { step: 'start', image: name + '.png', state: { secret: 'answer' }, probes: {}, time_ms: 0 },
        ],
      },
    ],
  }
}

const project = ProjectSchema.parse({
  name: 'demo',
  goal: '看清按钮',
  editable: ['page.css'],
  style: {
    version: 3,
    name: '水墨',
    brief: '留白',
    rules: ['分层'],
    refinements: ['主色更淡', '玩家反馈：先看清字'],
    reference: 'ref.png',
  },
  scenarios: [{ id: 'main', width: 800, height: 600, steps: [{ id: 'start' }] }],
  questions: [{ step: 'start', prompt: '文字是什么？', answer: 'private-answer' }],
})

test('仅提问使用分支摘要，不打开游戏文件或附加画面', async () => {
  const conversation = [{ message: '把按钮移到左侧', status: 'partial', reply: '未通过复测' }]
  const agent = new PiModel(
    { skillsRoot: resolve('skills'), conversation },
    async (schema, _, data, images) => {
      assert.deepEqual(images, [])
      assert.ok('conversation' in data && data.conversation === conversation)
      assert.ok('question' in data && data.question === '为什么？')
      assert.ok(!('files' in data))
      return schema.parse({ answer: '上次未通过复测。' })
    },
  )
  assert.equal(await agent.answer('为什么？'), '上次未通过复测。')
})

test('重构需要双顺序评审确认实质重排，普通提案仍不能在无缺陷时直接通过', async () => {
  for (const changed of [0, 1, 2]) {
    let n = 0
    const ask: Ask = async (schema, _, data, images) => {
      assert.doesNotMatch(JSON.stringify(data), /skillParameters|conversation/)
      return schema.parse({
        observations: [
          {
            frame: 1,
            criterion: 'goal',
            a: '操作区在左',
            b: '操作区在右',
            choice: images[0] === join('out', 'new.png') ? 'A' : 'B',
            composition: ++n <= changed ? 'recomposed' : 'similar',
          },
        ],
        summary: '对照',
        findings_a: [],
        findings_b: [],
      })
    }
    const old = evidence('old'),
      candidate = evidence('new')
    await review(ask, { ...project, questions: [] }, 'out', candidate, old, 'large')
    assert.equal(n, 2)
    assert.equal(decide(old, candidate, true).keep, false)
    assert.equal(decide(old, candidate, true, 'large').keep, changed === 2)
    assert.equal(decide(old, candidate, true, 'balanced').keep, true)
  }
})

test('questions stay blind; an order-biased judge cannot approve a change', async () => {
  for (const alwaysFirst of [true, false]) {
    const candidate = evidence('new')
    const orders: string[][] = []
    const ask: Ask = async (schema, _, data, images) => {
      assert.doesNotMatch(JSON.stringify(data), /private-answer|secret|\.png|start/)
      if ('questions' in data) {
        assert.deepEqual(Object.keys(data), ['questions'])
        assert.equal(images.length, 1)
        return schema.parse({ answers: ['wrong'] })
      }
      assert.ok('playerPreference' in data && data.playerPreference === '玩家反馈：先看清字')
      assert.ok('style' in data)
      assert.deepEqual(data.style, {
        version: 3,
        name: '水墨',
        brief: '留白',
        rules: ['分层'],
        palette: {},
        refinements: ['主色更淡', '玩家反馈：先看清字'],
      })
      orders.push(images)
      const first = images[0] === join('out', 'new.png')
      const faults = [{ frame: 1, category: '信息', evidence: '小字模糊', goal: '可识别' }]
      return schema.parse({
        observations: [
          {
            frame: 1,
            criterion: 'rules[0]',
            a: '面板较暗',
            b: '面板高亮',
            choice: alwaysFirst || first ? 'A' : 'B',
          },
        ],
        summary: '对照',
        findings_a: first ? faults : [],
        findings_b: first ? [] : faults,
      })
    }
    await review(ask, project, 'out', candidate, evidence('old'))
    assert.equal(orders.length, 2)
    assert.deepEqual(orders[0], [orders[1][1], orders[1][0], join('out', 'ref.png')])
    assert.equal(candidate.visual.preference, alwaysFirst ? 'tie' : 'candidate')
    assert.deepEqual(
      candidate.issues.map((i) => i.kind),
      ['answer', 'visual'],
    )
  }
})

test('按本轮成对证据区分留待打磨、可读性退步与两次真正持平的硬指标修复', async () => {
  const old = evidence('old')
  const issue = {
    scenario: 'main',
    step: 'start',
    probe: '信息',
    kind: 'visual',
    message: '模式难区分',
    actual: '纯文字',
    target: '有图标',
  }
  old.issues.push(issue)
  const font = { ...issue, probe: '说明', kind: 'font', message: '字小', actual: '13px', target: '14px' }
  const paired = async (mode: 'win' | 'loss' | 'draw' | 'biased') => {
    const next = evidence('new')
    const ask: Ask = async (schema, _, _data, images) => {
      const first = images[0] === join('out', 'new.png')
      const candidate = first ? 'A' : 'B'
      const common = { frame: 1, category: '材质', evidence: '面板偏平', goal: '加强金属质感' }
      const faults = [common, { ...common, category: '信息', evidence: '没有图标', goal: '添加图标' }]
      return schema.parse({
        observations: [
          {
            frame: 1,
            criterion: 'goal',
            a: first ? '有图标' : '无图标',
            b: first ? '无图标' : '有图标',
            choice: mode === 'draw' ? 'tie' : mode === 'biased' ? 'A' : candidate,
            loss: mode === 'loss' ? candidate : 'none',
          },
        ],
        summary: '逐帧比较',
        findings_a: first ? [common] : faults,
        findings_b: first ? faults : [common],
      })
    }
    await review(ask, { ...project, questions: [] }, 'out', next, old)
    return next
  }
  const win = await paired('win')
  assert.equal(win.issues[0].probe, '材质')
  assert.equal(decide(old, win, true).keep, true)
  win.issues.push(font)
  assert.match(decide(old, win, true).reason, /新增.*字小.*13px.*14px/)
  assert.equal(decide(old, await paired('draw'), true).keep, false)
  old.issues.push(font)
  const draw = await paired('draw')
  assert.equal(decide(old, draw, true).keep, true)
  assert.equal(decide(old, draw, true, 'large').keep, false)
  draw.visual.judgments!.pop()
  assert.equal(decide(old, draw, true).keep, false)
  assert.match(decide(old, await paired('biased'), true).reason, /交换顺序.*main.*start/)
  assert.match(decide(old, await paired('loss'), true).reason, /退步/)
})

test('all scenes are covered in bounded batches, and an unchanged winning frame vetoes promotion', async () => {
  const scenes = Array.from({ length: 10 }, (_, n) => ({ ...project.scenarios[0], id: 's' + n }))
  const shots = (label: string) => ({
    ...evidence(label),
    captures: scenes.map((s) => ({ ...evidence(label + s.id).captures[0], scenario: s.id })),
  })
  const recipe = { ...project, questions: [], scenarios: scenes }
  const counts: number[] = []
  const ask: Ask = async (schema, _, data, images, inspect) => {
    assert.ok('framesPerGroup' in data && typeof data.framesPerGroup === 'number')
    const n = data.framesPerGroup
    counts.push(n)
    inspect?.(
      images.map((p) => ({
        type: 'image',
        data: p.includes('s9.') ? 'identical' : p,
        mimeType: 'image/png',
      })),
    )
    const observations = Array.from({ length: n }, (_, i) => ({
      frame: i + 1,
      a: '文字很亮',
      b: '文字较暗',
      criterion: 'goal',
      choice: images[i].includes('new') ? 'A' : 'B',
    }))
    assert.throws(() => schema.parse({ observations: [], summary: '空', findings_a: [], findings_b: [] }))
    return schema.parse({ observations, summary: '检查', findings_a: [], findings_b: [] })
  }
  const candidate = shots('new')
  await review(ask, recipe, 'out', candidate, shots('old'))
  assert.deepEqual(counts, [8, 8, 2, 2])
  assert.equal(candidate.visual.preference, 'tie')
  assert.equal(candidate.issues[0].scenario, 's9')
  const partial = shots('old')
  partial.captures.splice(4, 1)
  await assert.rejects(review(ask, recipe, 'out', candidate, partial), /未对齐/)
})

test('insufficient evidence cannot yield a clean baseline', async () => {
  const ask: Ask = async (schema) =>
    schema.parse({
      observations: [{ frame: 1, criterion: 'goal', a: '白屏', b: null, choice: 'insufficient' }],
      summary: '无法识别',
      findings_a: [],
      findings_b: [],
    })
  const baseline = evidence('empty')
  await review(ask, { ...project, questions: [] }, 'out', baseline)
  assert.equal(baseline.issues[0].probe, '证据')
})

test('planning integrates both skills and scales canvas inputs without widening edit permissions', async () => {
  const view = ViewSchema.parse({ id: 'main', width: 800, height: 600 })
  const discovery = DiscoverySchema.parse({
    title: '游戏',
    controls: [],
    canvases: [],
    image: null,
    state_candidates: [],
    errors: [],
  })
  const target = { name: '入口', selector: '#open', is_button: true, is_solid_text: false }
  const start = {
    name: '首屏',
    click: null,
    key: null,
    canvas_x: null,
    canvas_y: null,
    delay_ms: 100,
    targets: [target],
  }
  const respond: Ask = async (schema, _, data) => {
    if ('history' in data) return schema.parse({ hypothesis: '改颜色', refinement: '提高亮度', edits: [] })
    const plan = {
      name: '水墨',
      brief: '留白',
      sourceState: 'conflict',
      concept: { needed: true, reason: '需在修改前统一两种冲突的美术方向' },
      objective: { step: '首屏', subject: '左侧入口', success: '主入口不与说明文字重叠' },
      rules: ['层级', '造型', '反馈'].map((scope) => ({
        source: '入口',
        scope,
        expected: '淡墨',
        counterexample: '过饱和',
      })),
      alternatives: ['水墨', '剪纸'].map((name) => ({ name, strengths: '可辨', cost: '改线条' })),
      palette: [
        { role: '底色', color: '#ffffff' },
        { role: '墨色', color: '#000000' },
      ],
      actions: [
        start,
        {
          ...start,
          name: '点击',
          canvas_x: 400,
          canvas_y: 300,
          targets: [{ ...target, is_button: false, is_solid_text: true }],
        },
      ],
    }
    assert.doesNotThrow(() => schema.parse({ ...plan, alternatives: [] }))
    assert.throws(() => schema.parse({ ...plan, alternatives: [plan.alternatives[0], plan.alternatives[0]] }))
    assert.throws(() => schema.parse({ ...plan, objective: { ...plan.objective, step: '不存在' } }))
    return schema.parse(plan)
  }
  const pi = new PiModel({ skillsRoot: resolve('skills') }, async (schema, instruction, data, images) => {
    assert.ok('skills' in data && data.skills)
    assert.deepEqual(Object.keys(data.skills).sort(), ['combat-feedback', 'mini-game-design'])
    if ('history' in data) {
      assert.equal('checks' in data && Array.isArray(data.checks) && data.checks[0].min_font, 14)
      assert.deepEqual(
        images,
        ['new.png', artwork, 'ref.png'].map((name) => join('out', name)),
      )
    } else {
      assert.deepEqual(images, ['start.png', 'explore.png'])
      assert.deepEqual('route' in data && data.route, discovery.route?.steps)
    }
    return respond(schema, instruction, data, images)
  })
  const files = { 'page.css': '#open {}' }
  const artwork = 'ge-art-' + 'f'.repeat(64) + '.webp'
  discovery.route = { steps: [{ label: '入口', selector: '#open' }], image: 'explore.png' }
  const result = await pi.direct(
    view,
    discovery,
    'start.png',
    '$mini-game-design $combat-feedback 统一画风和战斗反馈',
    files,
    null,
  )
  assert.deepEqual(result.editable, Object.keys(files))
  assert.equal(result.style.alternatives.length, 2)
  assert.equal(result.style.concept?.needed, true)
  assert.match(result.style.brief, /主入口不与说明文字重叠/)
  assert.match(result.style.rules[0], /反例：过饱和/)
  assert.deepEqual(result.scenarios[1].steps[1].point, [300, 225])
  assert.ok(result.scenarios[1].reduced_motion)
  assert.equal(result.checks[0].min_target, 36)
  assert.equal(result.checks[0].contrast, 4.5)
  assert.throws(() =>
    ProjectSchema.parse({ ...result, style: { ...result.style, artwork: '../' + artwork } }),
  )
  result.style.artwork = artwork
  result.style.reference = 'ref.png'
  assert.equal((await pi.propose(result, 'out', evidence('new'), files, [])).refinement, '提高亮度')
  const guide = '统一留白'
  const single = new PiModel(
    { skillsRoot: 'absent', uiSkill: false, feedbackSkill: false, smallScreen: false, artGuide: guide },
    async (schema, instruction, data, images) => {
      assert.ok('skills' in data)
      assert.deepEqual(data.skills, {})
      if (!('history' in data)) {
        assert.ok('artGuide' in data && data.artGuide === guide)
        assert.ok('feedback' in data && data.feedback === '玩家偏好')
        assert.ok('goal' in data && data.goal === '统一画风')
      }
      return respond(schema, instruction, data, images)
    },
  )
  const custom = await single.direct(view, discovery, 'start.png', '统一画风', files, null, '玩家偏好')
  assert.equal(custom.scenarios.length, 1)
  assert.equal(custom.goal, '统一画风')
  await single.propose(custom, 'out', evidence('new'), files, [])
})

test('UI and combat skill toggles are independent', async () => {
  for (const uiSkill of [true, false]) {
    const model = new PiModel(
      { skillsRoot: resolve('skills'), uiSkill, feedbackSkill: !uiSkill },
      async (schema, _, data) => {
        assert.ok('skills' in data && data.skills)
        assert.deepEqual(Object.keys(data.skills), [uiSkill ? 'mini-game-design' : 'combat-feedback'])
        return schema.parse({ hypothesis: '无需修改', refinement: '', edits: [] })
      },
    )
    await model.propose(
      { ...project, goal: '$mini-game-design $combat-feedback 让受击时的按钮更清晰' },
      'out',
      evidence('new'),
      {},
      [],
    )
  }
})
