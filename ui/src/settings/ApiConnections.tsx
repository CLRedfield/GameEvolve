import { useState } from 'react'
import { KeyRound, Plus } from 'lucide-react'
import { apiProtocols, type ApiConnection, type ApiInput } from '../../../src/model-controls.js'
import { api, message } from '../common.js'
import type { Item } from './controls.js'

type Protocol = ApiConnection['protocol']
export type ApiChanged = (previous?: string, connection?: ApiConnection) => Promise<void>

// The secret only lives in the password input until submit. Never prefill a
// stored key or put it in a settings draft, search result, or localStorage.
function ApiEditor({
  item,
  disabled,
  cancel,
  save,
}: {
  item?: ApiConnection
  disabled: boolean
  cancel: () => void
  save: (input: ApiInput) => void
}) {
  const [protocol, choose] = useState<Protocol>(item?.protocol ?? 'openai-completions')
  const [baseUrl, address] = useState(item?.baseUrl ?? apiProtocols[protocol][1])
  const same = item?.protocol === protocol && item.baseUrl === baseUrl.trim()
  return (
    <form
      className="api-editor"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault()
        if (disabled) return
        const fields = new FormData(event.currentTarget)
        save({
          provider: item?.provider,
          protocol,
          baseUrl,
          model: String(fields.get('model')),
          apiKey: String(fields.get('key')),
          vision: fields.get('mode') === 'vision',
        })
      }}
    >
      <label>
        接口类型
        <select
          value={protocol}
          disabled={disabled}
          onChange={(e) => {
            const next = e.target.value as Protocol
            if (!baseUrl || baseUrl === apiProtocols[protocol][1]) address(apiProtocols[next][1])
            choose(next)
          }}
        >
          {Object.entries(apiProtocols).map(([id, [name]]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        用途
        <select name="mode" defaultValue={item?.vision === false ? 'text' : 'vision'} disabled={disabled}>
          <option value="vision">聊天和项目（看图、工具调用）</option>
          <option value="text">仅文字聊天</option>
        </select>
      </label>
      <label className="full">
        API 地址（Base URL）
        <input
          type="text"
          required
          autoFocus
          spellCheck={false}
          maxLength={1024}
          disabled={disabled}
          placeholder={apiProtocols[protocol][1]}
          value={baseUrl}
          onChange={(e) => address(e.target.value)}
        />
      </label>
      <label>
        模型 ID
        <input
          name="model"
          type="text"
          defaultValue={item?.model}
          required
          disabled={disabled}
          spellCheck={false}
          maxLength={180}
          placeholder="填写服务商提供的模型名"
        />
      </label>
      <label>
        API Key
        <input
          name="key"
          type="password"
          autoComplete="new-password"
          maxLength={4096}
          required={!same}
          disabled={disabled}
          placeholder={same ? '留空沿用已保存的密钥' : '粘贴密钥，无需 Bearer'}
        />
      </label>
      <div className="full row wrap">
        <small>密钥在本机加密保存。使用 API 可能收费。</small>
        <div className="grow" />
        <button className="flat" type="button" disabled={disabled} onClick={cancel}>
          取消
        </button>
        <button className="primary" disabled={disabled}>
          保存并设为默认
        </button>
      </div>
    </form>
  )
}

export function useApiConnections({
  refresh,
  changed,
  disabled,
  offline,
  pending,
}: {
  refresh: () => Promise<void>
  changed: ApiChanged
  disabled: boolean
  offline: boolean
  pending: (value: boolean) => void
}) {
  const [items, list] = useState<ApiConnection[]>([])
  const [editing, edit] = useState<string>()
  const [notice, report] = useState('')
  const [error, fail] = useState('')
  async function load() {
    try {
      list(await api.apiConnections())
      fail('')
    } catch (e) {
      fail(message(e))
    }
  }
  const show = (id?: string) => {
    edit(id)
    report('')
    fail('')
  }
  async function update(input: ApiInput | string) {
    pending(true)
    report('')
    fail('')
    try {
      const previous = typeof input === 'string' ? input : input.provider
      const connection = typeof input === 'string' ? undefined : await api.saveApi(input)
      if (typeof input === 'string' && !(await api.removeApi(input))) return
      edit(undefined)
      await Promise.all([load(), refresh()])
      await changed(previous, connection)
      report(connection ? '已设为默认模型。可点「实测模型」检查连接。' : '已移除连接和本机密钥。')
    } catch (e) {
      fail(message(e))
    } finally {
      pending(false)
    }
  }
  const row: Item = {
    label: 'API 连接',
    note: offline
      ? '请先在「隐私与数据」关闭仅本地模式并保存。'
      : '使用 OpenAI 兼容接口、Anthropic 或 Gemini，无需登录订阅账号。',
    keywords: 'API Key 密钥 Base URL 地址 模型 ID OpenAI 兼容 Chat Completions Responses Claude Google 文字',
    stack: !!editing || !!items.length || !!error || !!notice,
    control: (
      <div className="identity api-connections">
        {editing === undefined ? (
          <>
            {items.map((c) => (
              <div key={c.provider} className="row identity-row">
                <span className="provider-icon">
                  <KeyRound size={16} />
                </span>
                <div className="api-name">
                  <strong>{c.model}</strong>
                  <small title={c.baseUrl}>
                    {new URL(c.baseUrl).host} · {apiProtocols[c.protocol][0].split(' · ').at(-1)} ·{' '}
                    {c.vision ? '聊天和项目' : '仅文字聊天'}
                  </small>
                </div>
                <button className="flat" disabled={disabled} onClick={() => update(c.provider)}>
                  移除
                </button>
                <button className="subtle" disabled={disabled || offline} onClick={() => show(c.provider)}>
                  编辑
                </button>
              </div>
            ))}
            <button className="subtle" disabled={disabled || offline} onClick={() => show('new')}>
              <Plus /> 添加 API
            </button>
          </>
        ) : (
          <ApiEditor
            item={items.find((c) => c.provider === editing)}
            disabled={disabled || offline}
            cancel={() => show()}
            save={update}
          />
        )}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    ),
  }
  return { row, load }
}
