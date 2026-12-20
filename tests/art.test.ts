import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { artDecision } from '../src/core/art.js'
import { ProjectSchema } from '../src/core/contracts.js'
import { imageHost, imageCollector, generateWithPi, toolId } from '../src/pi/imagegen.js'

test('示意图由模型决策或用户显式策略启动，不从目标措辞推断授权', () => {
  const project = ProjectSchema.parse({
    name: '项目',
    goal: '提升辨识度',
    editable: [],
    style: { name: '纸', rules: ['保留数字'], brief: '纸面' },
    scenarios: [{ id: '测试', width: 400, height: 700, steps: [{ id: '首屏' }] }],
  })
  for (const request of [project.goal, '只修改字号', '统一整体美术风格', '先调用 imagegen']) {
    assert.equal(artDecision('auto', project, request).needed, false)
    assert.equal(artDecision('auto', project, request, true).needed, true)
    assert.equal(artDecision('off', project, request, true).needed, false)
  }
  for (const goal of [
    '重新设计，但不要生图',
    '暂时不要生成图片',
    '不要再帮我生图',
    '别调用 Image Gen',
    'no image generation',
  ])
    assert.equal(artDecision('always', project, goal, true).needed, false, goal)
  project.style.concept = { needed: true, reason: '方向存在冲突' }
  assert.ok(artDecision('auto', project, '继续').needed)
  project.style.reference = 'reference.png'
  assert.equal(artDecision('auto', project, '继续').needed, false)
  project.max_rounds = 0
  assert.ok(!artDecision('auto', project, '评审界面设计', false).needed)
})

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const image = { type: 'image_generation_call', status: 'completed', result: png, id: 'ig_test' }
const item = { type: 'response.output_item.done', output_index: 0, item: image }
const end = { type: 'response.completed', response: { id: 'r_test', status: 'completed', output: [image] } }

test('只接收完成的单张图片，不把增量、文本、终帧重复或多图当成有效输出', () => {
  const c = imageCollector()
  c.accept({ ...item, item: { ...image, status: 'in_progress' } })
  c.accept({ ...item, item: { ...image, type: 'message' } })
  assert.throws(() => c.finish())
  c.accept(item)
  c.accept(end)
  assert.equal(c.finish().data, png)
  c.accept(item)
  assert.throws(() => c.finish())
})

test('真实 Pi Responses 适配器传递工具和参考图，模拟 SSE 返回单图；自动模式不使用按量 API', async (t) => {
  const credentials = new InMemoryCredentialStore()
  await credentials.modify('openai', async () => ({ type: 'api_key', key: 'not-a-real-key' }))
  const runtime = await ModelRuntime.create({
    credentials,
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: true,
  })
  const options = { skillsRoot: 'absent', provider: 'openai' }
  assert.throws(() => imageHost(runtime, options))
  const model = imageHost(runtime, { ...options, imageProvider: 'openai', imageModel: toolId })
  const requests: string[] = []
  const fetcher: typeof fetch = async (_input, init) => {
    requests.push(String(init?.body))
    const events = [item, end].map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('')
    return new Response(events, { headers: { 'content-type': 'text/event-stream' } })
  }
  t.mock.method(globalThis, 'fetch', fetcher)
  const stream = runtime.streamSimple.bind(runtime)
  t.mock.method(runtime, 'streamSimple', (...[m, context, opts]: Parameters<typeof stream>) =>
    stream(m, context, { ...opts, fetch: fetcher }),
  )
  const result = await generateWithPi(
    runtime,
    model,
    '只做一张图',
    { type: 'image', data: png, mimeType: 'image/png' },
    AbortSignal.timeout(5000),
  )
  assert.equal(requests.length, 1)
  const body = JSON.parse(requests[0])
  assert.equal(body.tools[0].type, toolId)
  assert.equal(body.tool_choice, 'required')
  assert.equal(body.parallel_tool_calls, false)
  assert.ok(JSON.stringify(body.input).includes(png))
  assert.equal(result.data, png)
})
