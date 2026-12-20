import { useEffect, useState } from 'react'
import { ArrowUpRight, LoaderCircle, RefreshCw } from 'lucide-react'
import type { Account, Provider, ImageModel } from '../../../src/desktop/shared.js'
import { api, message, type Model } from '../common.js'
import type { Change, Item } from './controls.js'
import { useApiConnections, type ApiChanged } from './ApiConnections.js'
import { ImageService } from '../ImageService.js'
import { ModelOptions, ThinkingOptions, chosenModel, changeModel } from '../ModelControls.js'
import { antigravity, type Thinking } from '../../../src/model-controls.js'

const names = { 'openai-codex': 'ChatGPT · Codex', openai: 'OpenAI · ChatGPT' }
type Props = {
  models: Model[]
  refresh: () => Promise<void>
  selected: string
  thinking: Thinking
  imageService: string
  change: Change
  onApiChange: ApiChanged
  offline: boolean
  error: string
  busy: boolean
}
export function useAccounts({
  models,
  refresh,
  selected,
  thinking,
  imageService,
  change,
  onApiChange,
  offline,
  error,
  busy,
}: Props) {
  const [accounts, list] = useState<Account[]>([])
  const [images, showImages] = useState<ImageModel[]>([])
  const [pending, wait] = useState<Provider | 'refresh' | 'probe' | 'api' | null>(null)
  const [probe, say] = useState('')
  const [notice, setNotice] = useState('')
  const [manual, setManual] = useState(false)
  const [code, typeCode] = useState('')
  const [loaded, ready] = useState(false)
  const model = chosenModel(models, selected)
  const google = accounts.find((a) => a.provider === antigravity)
  useEffect(() => say(''), [selected, offline])
  async function testModel() {
    wait('probe')
    say('等待确认或模型回复…')
    try {
      const result = await api.testModel(selected)
      say(
        result
          ? (model?.vision ? '工具调用正常，未测试看图或生图。' : '文字回复正常。') +
              '用时 ' +
              (result.elapsed / 1000).toFixed(1) +
              ' 秒。'
          : '',
      )
    } catch (e) {
      say(message(e))
    } finally {
      wait(null)
    }
  }
  const update = async () => {
    const [items, options] = await Promise.allSettled([api.accounts(), api.imageModels()])
    list(items.status === 'fulfilled' ? items.value : [])
    showImages(options.status === 'fulfilled' ? options.value : [])
    ready(true)
    if (items.status === 'rejected') throw items.reason
    if (options.status === 'rejected') throw Error('暂时无法读取生图模型，不影响聊天。')
  }
  const connections = useApiConnections({
    refresh: async () => {
      say('')
      await Promise.all([refresh(), update().catch((e) => setNotice(message(e)))])
    },
    changed: onApiChange,
    disabled: busy || !!pending,
    offline,
    pending: (value) => wait(value ? 'api' : null),
  })
  useEffect(() => {
    void connections.load()
    void update().catch((e) => setNotice(message(e)))
    return api.authEvent((m, manual) => {
      setNotice(m)
      setManual(manual)
    })
  }, [])
  async function connect(provider: Provider | 'refresh', logout = false) {
    say('')
    wait(provider)
    setNotice('')
    try {
      if (provider !== 'refresh') {
        if (logout) {
          if (!(await api.logout(provider))) return
        } else {
          setNotice(provider === antigravity ? '正在连接 Antigravity…' : '正在登录 ChatGPT…')
          await api.login(provider)
        }
      }
      await Promise.all([update(), refresh(), connections.load()])
      if (provider === antigravity) {
        setNotice(
          logout ? '已断开 Antigravity，未退出 Google 账号。' : '已连接。可在默认模型或输入框中选择 Gemini。',
        )
        return
      }
      setNotice(
        provider === 'refresh' ? '已重新读取本机模型。' : logout ? '已退出登录。' : '已登录，可选择模型。',
      )
    } catch (e) {
      setNotice(message(e))
    } finally {
      wait(null)
      setManual(false)
      typeCode('')
    }
  }
  const rows: Item[] = [
    connections.row,
    {
      label: '默认模型',
      note: '新对话使用此模型。选「自动」时只用 OpenAI 订阅，不会切换到计费 API。',
      stack: true,
      keywords: '看图 视觉 GPT Gemini Google 模型选择 实测 连接 检测 订阅 API',
      control: (
        <div>
          <div className="row models-line">
            <select
              aria-label="默认模型"
              disabled={!!pending || offline}
              value={selected}
              onChange={(e) => {
                const { selectedModel, thinking: next } = changeModel(models, e.target.value, thinking)
                change({ selectedModel, thinking: next })
              }}
            >
              <ModelOptions models={models} selected={selected} />
            </select>
            <button
              className="subtle"
              disabled={!!pending}
              onClick={() => connect('refresh')}
              title="刷新模型列表"
            >
              <RefreshCw className={pending === 'refresh' ? 'spin' : ''} />
              刷新
            </button>
            {model && (
              <button
                className="subtle"
                onClick={() => (pending === 'probe' ? api.respond(null) : testModel())}
                disabled={offline || busy || (!!pending && pending !== 'probe')}
                title={model.subscription ? '确认后发送一次检测请求' : '确认后发送一次 API 请求，可能收费'}
              >
                {pending === 'probe' ? '取消检测' : '实测模型'}
              </button>
            )}
          </div>
          {probe && (
            <p role="status" className="notice">
              {pending === 'probe' && <LoaderCircle className="spin" />}
              {probe}
            </p>
          )}
        </div>
      ),
    },
    {
      label: '订阅账号',
      note: 'ChatGPT 通过浏览器登录，Gemini 使用 Antigravity CLI 的账号额度。',
      stack: true,
      keywords: 'OpenAI ChatGPT Codex OAuth Google 谷歌 Gemini Antigravity Pro Ultra 套餐 登录 退出 刷新',
      control: (
        <div className="identity">
          {(['openai-codex', 'openai'] as const).map((provider) => {
            const account = accounts.find((a) => a.provider === provider)
            return (
              <div key={provider} className="row identity-row">
                <span className="provider-icon">{provider === 'openai-codex' ? 'C' : 'O'}</span>
                <div>
                  <strong>{names[provider]}</strong>
                  <small>
                    {!loaded
                      ? '读取中…'
                      : !account
                        ? '暂时无法读取'
                        : account.subscription
                          ? '已登录'
                          : account?.available
                            ? '已配置 API 密钥'
                            : '未登录'}
                  </small>
                </div>
                <div className="grow" />
                {account?.subscription ? (
                  <button
                    className="flat"
                    disabled={!!pending || busy}
                    onClick={() => connect(provider, true)}
                  >
                    退出登录
                  </button>
                ) : (
                  <button
                    className="subtle"
                    aria-label={provider === 'openai-codex' ? '通过 ChatGPT 登录 Codex' : '使用 OpenAI 登录'}
                    disabled={!!pending || offline || busy || !loaded}
                    onClick={() => connect(provider)}
                  >
                    登录
                    <ArrowUpRight />
                  </button>
                )}
              </div>
            )
          })}
          <div className="row identity-row">
            <span className="provider-icon">G</span>
            <div>
              <strong>Google · Antigravity</strong>
              <small>
                {!loaded
                  ? '读取中…'
                  : !google
                    ? '暂时无法读取'
                    : !google.installed
                      ? '未检测到官方 CLI（agy）'
                      : google.available
                        ? '已连接 · 选择 Gemini 时使用'
                        : '可连接 Google 账号'}
              </small>
            </div>
            <div className="grow" />
            {google?.subscription && (
              <button
                className="flat"
                disabled={!!pending || busy}
                onClick={() => connect(antigravity, true)}
              >
                断开
              </button>
            )}
            <button
              className="subtle"
              disabled={!!pending || offline || busy || !google}
              onClick={() => connect(antigravity)}
              title="通过官方 CLI 登录并读取 Gemini 模型和思考档位"
            >
              {google?.installed === false ? '安装指南' : google?.available ? '重新连接' : '连接 Google'}
              <ArrowUpRight />
            </button>
          </div>
          {offline && <p>仅本地模式已启用。请先在「隐私与数据」关闭并保存，再登录。</p>}
          {busy && <p>任务完成后可以切换账号。</p>}
          {notice && (
            <p className="notice" role="status">
              {pending && <LoaderCircle className="spin" />}
              {notice}
            </p>
          )}
          {manual && (
            <form
              className="row"
              onSubmit={async (e) => {
                e.preventDefault()
                try {
                  await api.respond(code)
                  setManual(false)
                  typeCode('')
                } catch (e) {
                  setNotice(message(e))
                }
              }}
            >
              <input
                type="password"
                autoComplete="off"
                value={code}
                maxLength={8191}
                onChange={(e) => typeCode(e.target.value)}
                placeholder="授权回调地址或授权码"
              />
              <button className="primary" disabled={!code.trim()}>
                提交
              </button>
            </form>
          )}
          {pending && pending !== 'refresh' && pending !== 'probe' && pending !== 'api' && (
            <button className="flat" onClick={() => api.respond(null)}>
              取消登录
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      ),
    },
    {
      label: '默认思考强度',
      note: '「自动」优先用中档。强度越高，通常等得越久，用量也越多。',
      keywords: '推理强度 reasoning 思考档位',
      control: (
        <select
          aria-label="默认思考强度"
          value={thinking}
          disabled={offline || !model}
          onChange={(e) => change({ thinking: e.target.value as Thinking })}
        >
          <ThinkingOptions model={model} value={thinking} />
        </select>
      ),
    },
    {
      label: '生图模型',
      note:
        model?.provider === antigravity
          ? 'Antigravity 只能看图。需要示意图时，请另选生图模型。'
          : '默认只用当前 OpenAI 订阅。单独选择 API 可能收费，可在「美术与技能」开启逐张确认。',
      keywords: '生图 图像模型 ImageGen',
      stack: true,
      control: (
        <div className="models-line row">
          <ImageService
            images={images}
            value={imageService}
            set={(imageService) => change({ imageService })}
            disabled={offline}
          />
          <small>
            {offline ? '仅本地' : !loaded ? '读取中…' : images.length ? images.length + ' 个可选' : '未配置'}
          </small>
        </div>
      ),
    },
  ]
  return {
    rows,
    authPending: !!pending && pending !== 'refresh',
    testing: pending === 'probe',
    updatingApi: pending === 'api',
  }
}
