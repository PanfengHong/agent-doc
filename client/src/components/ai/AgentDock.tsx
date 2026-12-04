import { useCallback, useEffect, useRef, useState } from 'react'
import { mockChat, streamMock } from '../../ai/mock'

export type AiScope = 'selection' | 'doc' | 'none'

interface Msg {
  id: number
  role: 'user' | 'ai'
  text: string
  pending: boolean
}

interface Props {
  docTitle: string
  onClose: () => void
  /** 发送时按选择的范围取上下文：选区 / 全文 / 只带问题 */
  getContext: (scope: AiScope) => string
}

const SCOPES: Array<{ id: AiScope; label: string; hint: string }> = [
  { id: 'selection', label: '本段', hint: '只带选中或光标所在段落的文字' },
  { id: 'doc', label: '全文', hint: '带整篇文档的文字（长文可能较慢）' },
  { id: 'none', label: '仅提问', hint: '不读文档，只回答你的问题' },
]

const EXAMPLES = ['把这段说得更直接一点', '给这篇文档起三个标题', '这段可以拆成哪几步？']

/**
 * 右侧 AI 对话面板。
 *
 * P1 只做纯对话：上下文按「本段 / 全文 / 仅提问」取，回复走本地模拟流式，
 * 不写文档。等 provider 接上，把 mockChat 换成远程调用、把消息体换成 SSE 即可。
 */
export function AgentDock({ docTitle, onClose, getContext }: Props) {
  const [messages, setMessages] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [scope, setScope] = useState<AiScope>('selection')
  const [streaming, setStreaming] = useState(false)
  const seqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  // 打开面板就把焦点交给输入框，少一次点击
  useEffect(() => {
    boxRef.current?.focus()
  }, [])

  // 流式期间内容每几十毫秒变一次，跟着滚到底部
  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages])

  const send = useCallback(() => {
    const question = input.trim()
    if (!question || streaming) return

    const userId = ++seqRef.current
    const aiId = ++seqRef.current
    setInput('')
    setMessages((prev) => [
      ...prev,
      { id: userId, role: 'user', text: question, pending: false },
      { id: aiId, role: 'ai', text: '', pending: true },
    ])

    const controller = new AbortController()
    abortRef.current = controller
    setStreaming(true)

    void streamMock(
      mockChat(question, getContext(scope), docTitle),
      (chunk) => {
        setMessages((prev) =>
          prev.map((m) => (m.id === aiId ? { ...m, text: m.text + chunk } : m)),
        )
      },
      controller.signal,
    ).then(() => {
      setMessages((prev) => prev.map((m) => (m.id === aiId ? { ...m, pending: false } : m)))
      setStreaming(false)
    })
  }, [docTitle, getContext, input, scope, streaming])

  const stop = useCallback(() => {
    abortRef.current?.abort()
    setStreaming(false)
    setMessages((prev) => prev.map((m) => (m.pending ? { ...m, pending: false } : m)))
  }, [])

  const reset = useCallback(() => {
    abortRef.current?.abort()
    setStreaming(false)
    setMessages([])
    setInput('')
    boxRef.current?.focus()
  }, [])

  return (
    <aside className="agent-dock" data-role="ai-dock" aria-label="AI 助手">
      <div className="agent-head">
        <span className="agent-title">AI 助手</span>
        <span className="ai-badge">本地模拟</span>
        <span className="agent-head-gap" />
        <button type="button" className="agent-icon-btn" onClick={reset} title="新会话">
          新会话
        </button>
        <button
          type="button"
          className="agent-icon-btn"
          data-role="ai-close"
          onClick={onClose}
          title="收起面板"
          aria-label="收起 AI 助手"
        >
          ✕
        </button>
      </div>

      <div className="agent-context">
        {SCOPES.map((s) => (
          <button
            key={s.id}
            type="button"
            className={scope === s.id ? 'agent-chip is-on' : 'agent-chip'}
            title={s.hint}
            onClick={() => setScope(s.id)}
          >
            参考：{s.label}
          </button>
        ))}
      </div>

      <div className="agent-list" ref={listRef} aria-live="polite">
        {messages.length === 0 ? (
          <div className="agent-empty">
            <p className="agent-empty-title">围绕这篇文档聊点什么</p>
            <p className="agent-empty-sub">
              {docTitle ? `当前文档：${docTitle}` : '当前文档还没有标题'}
            </p>
            <div className="agent-examples">
              {EXAMPLES.map((text) => (
                <button
                  key={text}
                  type="button"
                  className="agent-example"
                  onClick={() => {
                    setInput(text)
                    boxRef.current?.focus()
                  }}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={m.role === 'user' ? 'agent-msg is-user' : 'agent-msg'}>
              <div className="agent-bubble">
                {m.text || (m.pending ? '正在整理…' : '')}
                {m.pending && <span className="ai-caret" />}
              </div>
            </div>
          ))
        )}
      </div>

      <div className="agent-composer">
        <textarea
          ref={boxRef}
          className="agent-input"
          data-role="ai-input"
          rows={2}
          placeholder="问问这篇文档，Enter 发送，Shift+Enter 换行"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        <div className="agent-actions">
          <span className="agent-hint">P1 · 本地模拟，不写入文档</span>
          {streaming ? (
            <button type="button" className="ai-btn" onClick={stop} data-role="ai-stop">
              停止
            </button>
          ) : (
            <button
              type="button"
              className="ai-btn is-primary"
              data-role="ai-send"
              onClick={send}
              disabled={!input.trim()}
            >
              发送
            </button>
          )}
        </div>
      </div>
    </aside>
  )
}
