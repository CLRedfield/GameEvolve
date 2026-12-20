import { marked, type Token } from 'marked'
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Copy, Check } from 'lucide-react'
import { api } from './common.js'

function CodeBlock({ value, language }: { value: string; language?: string }) {
  const [copied, mark] = useState('')
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => mark(''), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <div className="code-block">
      <div className="row">
        <span>{language?.split(/\s/)[0]?.slice(0, 40) || '代码'}</span>
        <button
          className="flat"
          aria-label="复制代码"
          onClick={async () => {
            try {
              await api.copy(value)
              mark('已复制')
            } catch {
              mark('复制失败')
            }
          }}
        >
          {copied === '已复制' ? <Check /> : <Copy />}
          {copied || '复制代码'}
        </button>
      </div>
      <pre>
        <code>{value}</code>
      </pre>
    </div>
  )
}

// Render an allowlist of structural tokens as React nodes. No raw HTML,
// navigations or remote images from generated text enter the desktop.
function body(tokens: Token[]): ReactNode {
  return tokens.map((token, i) => {
    const inside = () =>
      'tokens' in token && token.tokens ? body(token.tokens) : 'text' in token ? token.text : token.raw
    switch (token.type) {
      case 'space':
        return null
      case 'br':
        return <br key={i} />
      case 'hr':
        return <hr key={i} />
      case 'paragraph':
        return <p key={i}>{inside()}</p>
      case 'heading':
        return <h4 key={i}>{inside()}</h4>
      case 'strong':
        return <strong key={i}>{inside()}</strong>
      case 'em':
        return <em key={i}>{inside()}</em>
      case 'del':
        return <del key={i}>{inside()}</del>
      case 'code':
        return <CodeBlock key={i} value={token.text} language={token.lang} />
      case 'codespan':
        return <code key={i}>{token.text}</code>
      case 'blockquote':
        return <blockquote key={i}>{inside()}</blockquote>
      case 'list': {
        const Tag = token.ordered ? 'ol' : 'ul'
        return (
          <Tag key={i}>
            {token.items.map((item: { tokens: Token[] }, k: number) => (
              <li key={k}>{body(item.tokens)}</li>
            ))}
          </Tag>
        )
      }
      case 'table': {
        type Cell = { tokens: Token[] }
        return (
          <div className="table-scroll" key={i}>
            <table>
              <thead>
                <tr>
                  {token.header.map((c: Cell, j: number) => (
                    <th key={j}>{body(c.tokens)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {token.rows.map((row: Cell[], k: number) => (
                  <tr key={k}>
                    {row.map((c, j) => (
                      <td key={j}>{body(c.tokens)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
      case 'text':
        return <Fragment key={i}>{inside()}</Fragment>
      default:
        return token.raw
    }
  })
}
export function Reply({ value }: { value?: string }) {
  const content = useMemo(() => {
    if (!value) return null
    try {
      return body(marked.lexer(value, { breaks: true, gfm: true }))
    } catch {
      return value
    }
  }, [value])
  return <div className="reply-body">{content}</div>
}
