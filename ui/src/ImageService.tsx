import type { ImageModel } from '../../src/desktop/shared.js'
import { isApiConnection } from '../../src/model-controls.js'

export const strategies = {
  auto: '自动 · 大改先出稿',
  always: '必需 · 先通过设计稿检查',
  off: '不生成',
}
export function ImageService({
  images,
  value,
  set,
  disabled = false,
  inherit = false,
}: {
  images: ImageModel[]
  value: string
  set: (value: string) => void
  disabled?: boolean
  inherit?: boolean
}) {
  const key = (m: ImageModel) => m.provider + ':' + m.id
  return (
    <select aria-label="生图通道" disabled={disabled} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{inherit ? '跟随设置' : '自动 · 仅用当前 OpenAI 订阅'}</option>
      {value && !images.some((m) => key(m) === value) && (
        <option value={value} disabled>
          {value} · 不可用
        </option>
      )}
      {images.map((m) => (
        <option value={key(m)} key={key(m)}>
          {m.name}
          {!isApiConnection(m.provider) && ' · ' + m.provider} · {m.subscription ? '订阅' : 'API 计费'}
        </option>
      ))}
    </select>
  )
}
