import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { SLASH_COMMANDS, mockReply, streamMock, type SlashCommand } from '../../ai/mock'

interface Props {
  editor: Editor | null
  /** 未登录时为 false：既不弹菜单，也不响应 / */
  enabled: boolean
}

interface Trigger {
  /** 斜杠所在位置 */
  from: number
  /** 光标位置（过滤词末尾） */
  to: number
  query: string
}

interface Placement {
  left: number
  top: number
}

interface Card extends Placement {
  id: number
  cmd: SlashCommand
  source: string
  text: string
  done: boolean
  /** 生成结果替换的区间；续写时 from === to（插入点） */
  from: number
  to: number
}

const MENU_W = 280
const MENU_H = 316
const CARD_W = 360
const GAP = 6

/** 贴着光标摆，超出视口就翻到上面 / 左边 */
function place(left: number, top: number, bottom: number, width: number, height: number): Placement {
  const x = Math.max(12, Math.min(left, window.innerWidth - width - 12))
  const y = bottom + height + GAP > window.innerHeight ? Math.max(12, top - height - GAP) : bottom + GAP
  return { left: x, top: y }
}

/**
 * 富文本里的斜杠菜单：
 *   /  →  过滤  →  选中命令  →  本地模拟流式生成  →  应用 / 丢弃 / 重试
 *
 * 生成期间不往 Y.Doc 写任何东西（卡片是浮层），点「应用」才一次性写入，
 * 这样协作者看到的是一次成型，撤销也是一步。
 */
export function SlashMenu({ editor, enabled }: Props) {
  const [trigger, setTrigger] = useState<Trigger | null>(null)
  const [menuPos, setMenuPos] = useState<Placement | null>(null)
  const [active, setActive] = useState(0)
  const [card, setCard] = useState<Card | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)

  const closeMenu = useCallback(() => {
    setTrigger(null)
    setMenuPos(null)
    setActive(0)
  }, [])

  const items = useMemo(() => {
    const q = trigger?.query.trim().toLowerCase() ?? ''
    if (!q) return SLASH_COMMANDS
    return SLASH_COMMANDS.filter(
      (cmd) => cmd.label.toLowerCase().includes(q) || cmd.keywords.toLowerCase().includes(q),
    )
  }, [trigger?.query])

  // 检测 / 触发与过滤：只在普通文本块里生效，代码块和已有选区都不弹
  useEffect(() => {
    if (!editor || !enabled) return

    const sync = () => {
      const { selection } = editor.state
      const $from = selection.$from
      if (!selection.empty || !$from.parent.isTextblock) return closeMenu()
      if ($from.parent.type.name === 'codeBlock') return closeMenu()

      const before = $from.parent.textBetween(
        Math.max(0, $from.parentOffset - 24),
        $from.parentOffset,
        undefined,
        '\ufffc',
      )
      // 中文没有空格，行尾直接敲 / 也要能呼出；拉丁字符（a/b、2024/03）不触发
      const match = /(?:^|[\s\u3000\u4e00-\u9fa5])\/([^\s/]{0,12})$/.exec(before)
      if (!match) return closeMenu()

      const query = match[1]
      const coords = editor.view.coordsAtPos($from.pos)
      setTrigger({ from: $from.pos - query.length - 1, to: $from.pos, query })
      setMenuPos(place(coords.left, coords.top, coords.bottom, MENU_W, MENU_H))
      setActive(0)
    }

    editor.on('update', sync)
    editor.on('selectionUpdate', sync)
    editor.on('blur', closeMenu)
    return () => {
      editor.off('update', sync)
      editor.off('selectionUpdate', sync)
      editor.off('blur', closeMenu)
    }
  }, [closeMenu, editor, enabled])

  // 没登录 / 换文档 / 换编辑器：收起菜单与卡片，停掉还在跑的模拟流
  useEffect(() => {
    closeMenu()
    abortRef.current?.abort()
    setCard(null)
  }, [closeMenu, editor, enabled])

  useEffect(() => () => abortRef.current?.abort(), [])

  const runCommand = useCallback(
    (cmd: SlashCommand) => {
      if (!editor || !trigger) return

      const pos = trigger
      closeMenu()
      // 先把 / 和过滤词从文档里删掉，再基于新光标位置取段落范围
      editor.chain().focus().deleteRange({ from: pos.from, to: pos.to }).run()

      const $from = editor.state.selection.$from
      const blockFrom = $from.start()
      const blockTo = $from.end()
      const source = cmd.replace
        ? editor.state.doc.textBetween(blockFrom, blockTo, ' ')
        : editor.state.doc.textBetween(blockFrom, $from.pos, ' ')

      const coords = editor.view.coordsAtPos($from.pos)
      const id = ++seqRef.current
      const placement = place(coords.left, coords.top, coords.bottom, CARD_W, 220)

      setCard({
        id,
        cmd,
        source,
        text: '',
        done: false,
        from: cmd.replace ? blockFrom : $from.pos,
        to: cmd.replace ? blockTo : $from.pos,
        ...placement,
      })

      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      void streamMock(
        mockReply(cmd.id, source),
        (chunk) => {
          setCard((cur) => (cur && cur.id === id ? { ...cur, text: cur.text + chunk } : cur))
        },
        controller.signal,
      ).then(() => {
        setCard((cur) => (cur && cur.id === id ? { ...cur, done: true } : cur))
      })
    },
    [closeMenu, editor, trigger],
  )

  const retry = useCallback(() => {
    if (!editor || !card) return
    const { cmd, source } = card
    const id = ++seqRef.current
    setCard({ ...card, id, text: '', done: false })

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    void streamMock(
      mockReply(cmd.id, source),
      (chunk) => {
        setCard((cur) => (cur && cur.id === id ? { ...cur, text: cur.text + chunk } : cur))
      },
      controller.signal,
    ).then(() => {
      setCard((cur) => (cur && cur.id === id ? { ...cur, done: true } : cur))
    })
  }, [card, editor])

  const apply = useCallback(() => {
    if (!editor || !card || !card.text) return
    const max = editor.state.doc.content.size
    const to = Math.min(card.to, max)
    const from = Math.min(card.from, to)
    editor.chain().focus().insertContentAt({ from, to }, card.text).run()
    setCard(null)
  }, [card, editor])

  const discard = useCallback(() => {
    abortRef.current?.abort()
    setCard(null)
  }, [])

  // 菜单与卡片打开时抢在 ProseMirror 之前处理按键
  useEffect(() => {
    if (!trigger && !card) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (card) discard()
        else closeMenu()
        return
      }
      if (!trigger) return
      // 过滤不到任何命令时不抢按键，避免用户想换行却被吞掉
      if (items.length === 0) return
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        e.stopPropagation()
        setActive((i) => (items.length ? (i + 1) % items.length : 0))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        setActive((i) => (items.length ? (i - 1 + items.length) % items.length : 0))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        const cmd = items[Math.min(active, items.length - 1)]
        if (cmd) runCommand(cmd)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, card, closeMenu, discard, items, runCommand, trigger])

  if (!enabled) return null

  return (
    <>
      {trigger && menuPos && items.length > 0 && (
        <div
          className="ai-slash"
          style={{ left: menuPos.left, top: menuPos.top, width: MENU_W }}
          data-role="ai-slash"
        >
          <div className="ai-slash-head">AI 写作</div>
          <ul className="ai-slash-list">
            {items.map((cmd, i) => (
              <li key={cmd.id}>
                <button
                  type="button"
                  className={i === active ? 'ai-slash-item is-active' : 'ai-slash-item'}
                  data-command={cmd.id}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    runCommand(cmd)
                  }}
                  onMouseEnter={() => setActive(i)}
                >
                  <span className="ai-slash-label">{cmd.label}</span>
                  <span className="ai-slash-hint">{cmd.hint}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="ai-slash-foot">
            <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
            <span className="ai-badge">本地模拟</span>
          </div>
        </div>
      )}

      {card && (
        <div
          className="ai-card"
          style={{ left: card.left, top: card.top, width: CARD_W }}
          data-role="ai-card"
        >
          <div className="ai-card-head">
            <span>{card.done ? `AI 建议 · ${card.cmd.label}` : `AI 生成中 · ${card.cmd.label}`}</span>
            <span className="ai-badge">本地模拟</span>
          </div>
          <div className="ai-card-body" aria-live="polite">
            {card.text || '正在生成…'}
            {!card.done && <span className="ai-caret" />}
          </div>
          <div className="ai-card-foot">
            <button
              type="button"
              className="ai-btn is-primary"
              data-role="ai-apply"
              onClick={apply}
              disabled={!card.done || !card.text}
            >
              应用
            </button>
            <button type="button" className="ai-btn" onClick={retry} disabled={!card.done}>
              重试
            </button>
            <button type="button" className="ai-btn" onClick={discard}>
              丢弃
            </button>
            <span className="ai-card-source">
              {card.cmd.replace ? '替换当前段落' : '插入到光标处'}
            </span>
          </div>
        </div>
      )}
    </>
  )
}
