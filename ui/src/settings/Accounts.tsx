import { useEffect, useState } from 'react'
import { ArrowUpRight, LoaderCircle, RefreshCw } from 'lucide-react'
import type { Account, Provider, ImageModel } from '../../../src/desktop/shared.js'
import { api, message, type Model } from '../common.js'
import type { Change, Item } from './controls.js'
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
  offline,
  error,
  busy,
}: Props) {
  const [accounts, list] = useState<Account[]>([])
  const [images, showImages] = useState<ImageModel[]>([])
  const [pending, wait] = useState<Provider | 'refresh' | 'probe' | null>(null)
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
    say('等待确认或模型响应…')
    try {
      const result = await api.testModel(selected)
      say(
        result
          ? result.model +
              ' 在 ' +
              (result.elapsed / 1000).toFixed(1) +
              ' 秒内返回了正确的结构化结果。未测试游戏或生图。'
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
    if (options.status === 'rejected') throw Error('生图通道暂时无法读取。仍可使用可用的对话模型。')
  }
  useEffect(() => {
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
          setNotice(provider === antigravity ? '正在连接 Antigravity…' : '正在连接 Pi…')
          await api.login(provider)
        }
      }
      await Promise.all([update(), refresh()])
      if (provider === antigravity) {
        setNotice(
          logout
            ? '已断开 Antigravity，未退出 Google 账号。'
            : '已更新 Gemini 模型。可在下方选择默认模型并保存，或在输入框单独切换。',
        )
        return
      }
      setNotice(
        provider === 'refresh'
          ? '已重新读取本机模型。'
          : logout
            ? '已退出该提供方。'
            : '已完成授权，请检查可用模型。',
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
    {
      label: '模型账号',
      note: 'ChatGPT 授权单独保存在 D 盘。Gemini 使用官方 CLI 当前账号的 Antigravity 额度（Google AI Pro / Ultra），不需要 API Key。',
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
                          ? '已保存订阅登录'
                          : account?.available
                            ? '已配置其他凭据'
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
          {pending && pending !== 'refresh' && pending !== 'probe' && (
            <button className="flat" onClick={() => api.respond(null)}>
              取消登录
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      ),
    },
    {
      label: '默认视觉模型',
      note: '自动仅用 OpenAI 订阅。选 Gemini 即使用 Antigravity 额度，额度不足时不会改用 API。手动选择 API 模型可能另计费。',
      stack: true,
      keywords: '看图 GPT Gemini Google 模型选择 实测 连接 检测 订阅',
      control: (
        <div>
          <div className="row models-line">
            <select
              aria-label="默认视觉模型"
              disabled={pending === 'probe'}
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
            {model?.subscription && (
              <button
                className="subtle"
                onClick={() => (pending === 'probe' ? api.respond(null) : testModel())}
                disabled={offline || busy || (!!pending && pending !== 'probe')}
                title="使用一次订阅请求检测工具调用，确认后才发送"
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
      label: '默认思考强度',
      note: '自动优先使用中档。更高档位可能增加耗时与用量。新任务使用这里的默认值；在已有会话的输入框可单独调整。',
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
      label: '示意图生成通道',
      note:
        model?.provider === antigravity
          ? 'Antigravity 支持看图，不提供示意图生成。可在「美术与技能」选择「不生成」，或单独指定生图通道。API 可能另计费。'
          : '默认只尝试当前 OpenAI 订阅的 ImageGen，不自动切换付费 API。列出通道不代表账号一定有生图权限。生图确认在「美术与技能」中设置。',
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
            {offline
              ? '仅本地'
              : !loaded
                ? '读取中…'
                : images.length
                  ? images.length + ' 个候选'
                  : '暂无通道'}
          </small>
        </div>
      ),
    },
  ]
  return { rows, authPending: !!pending && pending !== 'refresh', testing: pending === 'probe' }
}
