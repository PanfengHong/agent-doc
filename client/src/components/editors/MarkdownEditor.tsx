import { useEffect, useMemo, useRef, useState } from 'react'
import * as Y from 'yjs'
import { renderMarkdown } from '../../markdown'

interface Props {
  doc: Y.Doc
}

/** 标记本地写入：Y.Text 的观察者据此跳过「自己触发的」变更，避免回环 */
const LOCAL = Symbol('md-local')

type Mode = 'split' | 'edit' | 'preview'

const MODE_KEY = 'agent-doc:md-mode'

/**
 * 把「旧文本的某个偏移」映射到「新文本的偏移」。
 * Y.Text 的 delta 描述的是旧 → 新的操作序列：
 * retain 跳过、delete 抵消、insert 增加。只有落在光标之前的变化才需要平移光标。
 */
function cursorShift(
  delta: Array<{
    retain?: number
    insert?: string | object
    delete?: number
  }>,
  cursor: number,
): number {
  let pos = 0 // 旧文本中的位置
  let shift = 0
  for (const d of delta) {
    if (d.retain !== undefined) {
      pos += d.retain
      continue
    }
    const del = d.delete ?? 0
    const ins = typeof d.insert === 'string' ? d.insert.length : 0
    if (pos >= cursor) return shift // 变化整体在光标之后，不动
    if (pos + del <= cursor) {
      shift += ins - del
      pos += del
    } else {
      // 删除区间跨过了光标，光标会被夹到变更起点
      shift += -(cursor - pos) + ins
      pos += del
    }
  }
  return shift
}

/**
 * Markdown 文档编辑器。
 *
 * 数据用 Y.Text 存源码，而不是把源码塞进 Y.Map 或富文本编辑器：
 * 纯文本的 CRDT 合并粒度就是字符，两人同时在同一段里打字不会互相覆盖，
 * 这是 Y.Text 相比「整段字符串覆盖」唯一的、也是最关键的优势。
 */
export function MarkdownEditor({ doc }: Props) {
  const text = doc.getText('markdown')
  const taRef = useRef<HTMLTextAreaElement>(null)
  const [value, setValue] = useState(() => text.toString())
  const [mode, setMode] = useState<Mode>(() => {
    const saved = localStorage.getItem(MODE_KEY)
    return saved === 'edit' || saved === 'preview' ? saved : 'split'
  })

  useEffect(() => {
    localStorage.setItem(MODE_KEY, mode)
  }, [mode])

  // 远端变更 → 回填 textarea，并按 delta 修正本地光标
  useEffect(() => {
    const observe = (event: Y.YTextEvent, tx: Y.Transaction) => {
      if (tx.origin === LOCAL) return
      const ta = taRef.current
      const focused = ta !== null && document.activeElement === ta
      const start = ta?.selectionStart ?? 0
      const end = ta?.selectionEnd ?? 0
      const next = text.toString()

      setValue(next)

      if (!focused || !ta) return
      const shiftStart = cursorShift(event.delta, start)
      const shiftEnd = cursorShift(event.delta, end)
      // 等 React 把新 value 写进 DOM 再恢复选区，否则会被打回末尾
      requestAnimationFrame(() => {
        const el = taRef.current
        if (!el) return
        el.selectionStart = Math.max(0, Math.min(next.length, start + shiftStart))
        el.selectionEnd = Math.max(0, Math.min(next.length, end + shiftEnd))
      })
    }

    text.observe(observe)
    // 订阅之前可能已经有远端内容（sync 早于 effect）
    setValue(text.toString())
    return () => text.unobserve(observe)
  }, [text])

  // 撤销栈只跟踪本地编辑，避免 Ctrl+Z 把同事刚写的内容撤掉
  const undoRef = useRef<Y.UndoManager | null>(null)
  useEffect(() => {
    const manager = new Y.UndoManager(text, {
      trackedOrigins: new Set([LOCAL]),
    })
    undoRef.current = manager
    return () => manager.destroy()
  }, [text])

  const applyLocal = (next: string) => {
    const prev = text.toString()
    if (next === prev) return

    // 最小 diff：只把真正变化的那一段写进 CRDT。
    // 整段 replace（delete(0, len) + insert）会把光标位置全部作废，
    // 也会让远端看到「整篇被删了又重写」的抖动。
    let start = 0
    const max = Math.min(prev.length, next.length)
    while (start < max && prev[start] === next[start]) start += 1

    let endPrev = prev.length
    let endNext = next.length
    while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
      endPrev -= 1
      endNext -= 1
    }

    doc.transact(() => {
      if (endPrev > start) text.delete(start, endPrev - start)
      const insert = next.slice(start, endNext)
      if (insert) text.insert(start, insert)
    }, LOCAL)

    setValue(next)
  }

  const html = useMemo(() => renderMarkdown(value), [value])

  const stats = useMemo(() => {
    const chars = value.replace(/\s/g, '').length
    const lines = value ? value.split('\n').length : 0
    return { chars, lines }
  }, [value])

  return (
    <div className="md-editor" data-mode={mode}>
      <div className="md-toolbar">
        <span className="md-stats">
          {stats.chars} 字 · {stats.lines} 行
        </span>
        <div className="md-tools">
          <span className="md-badge">Markdown</span>
          <div className="md-modes" role="group" aria-label="视图模式">
            {(
              [
                ['split', '分栏'],
                ['edit', '源码'],
                ['preview', '预览'],
              ] as Array<[Mode, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`md-mode${mode === key ? ' is-active' : ''}`}
                onClick={() => setMode(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="md-panes">
        {mode !== 'preview' && (
          <textarea
            ref={taRef}
            className="md-source"
            value={value}
            spellCheck={false}
            placeholder="# 从这里开始写 Markdown"
            onChange={(e) => applyLocal(e.target.value)}
            onKeyDown={(e) => {
              const manager = undoRef.current
              if (!manager) return
              const mod = e.ctrlKey || e.metaKey
              if (mod && e.key.toLowerCase() === 'z') {
                e.preventDefault()
                if (e.shiftKey) manager.redo()
                else manager.undo()
              }
              // Tab 插入两个空格，而不是跳出输入框
              if (e.key === 'Tab') {
                e.preventDefault()
                const el = e.currentTarget
                const at = el.selectionStart
                applyLocal(`${value.slice(0, at)}  ${value.slice(el.selectionEnd)}`)
                requestAnimationFrame(() => {
                  if (taRef.current) taRef.current.selectionStart = taRef.current.selectionEnd = at + 2
                })
              }
            }}
          />
        )}
        {mode !== 'edit' && (
          <div
            className="md-preview markdown-body"
            data-role="md-preview"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
      </div>
    </div>
  )
}
