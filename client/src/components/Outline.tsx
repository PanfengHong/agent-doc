import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import type { Transaction } from '@tiptap/pm/state'

interface Props {
  editor: Editor | null
  canvasRef: RefObject<HTMLDivElement>
  open: boolean
  onToggle: () => void
}

interface Heading {
  level: number
  text: string
}

/** 判定线：距画布顶部多少像素以内算「已越过该标题」 */
const ACTIVE_LINE = 96
/** 跳转后标题距离顶部的留白 */
const JUMP_OFFSET = 24
/** 点击跳转后短暂锁定高亮，避免平滑滚动途中的 scroll 事件把高亮来回拉扯 */
const LOCK_MS = 600

/**
 * 读标题纯文本，剔除 ProseMirror 的 widget 装饰。
 * 协同光标是 widget decoration，会被插进标题 DOM 内部（带一个用户名牌），
 * 直接读 textContent 会把「访客 42」当成标题正文，表现为大纲里
 * 「技访客 42术方案」。widget 按定义不属于文档内容，克隆后整段删掉即可。
 */
function readHeadingText(el: HTMLElement) {
  const clone = el.cloneNode(true) as HTMLElement
  clone
    .querySelectorAll(
      '.collaboration-cursor__caret, .collaboration-cursor__selection, .ProseMirror-widget',
    )
    .forEach((node) => node.remove())
  return (clone.textContent ?? '').trim()
}

export function Outline({ editor, canvasRef, open, onToggle }: Props) {
  const [headings, setHeadings] = useState<Heading[]>([])
  const [active, setActive] = useState(0)
  const lockUntil = useRef(0)

  // 每次都从 DOM 现取：ProseMirror 编辑后节点可能被替换，缓存 Element 会失效
  const getElements = useCallback((): HTMLElement[] => {
    if (!editor) return []
    return Array.from(editor.view.dom.querySelectorAll<HTMLElement>('h1, h2, h3'))
  }, [editor])

  const collect = useCallback(() => {
    const next = getElements().map((el) => ({
      level: Number(el.tagName.slice(1)),
      text: readHeadingText(el),
    }))
    setHeadings(next)
    setActive((prev) => (prev < next.length ? prev : Math.max(0, next.length - 1)))
  }, [getElements])

  // 正文变化时重建大纲。防抖是因为每敲一个字都会触发。
  //
  // 注意：这里必须监听 transaction 而不是 update。接入 Collaboration 扩展后，
  // 文档变更是经 y-prosemirror 的插件派发的，Tiptap 的 update 事件不会触发，
  // 只订阅 update 会表现为「标题明明加了，大纲一直是空的」。
  useEffect(() => {
    if (!editor) return
    collect()

    let timer: number | undefined
    const schedule = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(collect, 160)
    }
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (transaction.docChanged) schedule()
    }

    editor.on('transaction', onTransaction)
    editor.on('update', schedule)
    return () => {
      editor.off('transaction', onTransaction)
      editor.off('update', schedule)
      window.clearTimeout(timer)
    }
  }, [editor, collect])

  // 展开时重新数一遍，收起期间可能改过标题
  useEffect(() => {
    if (open) collect()
  }, [open, collect])

  // 滚动高亮：找出最后一个越过判定线的标题
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !open || headings.length === 0) return

    let frame = 0
    const update = () => {
      frame = 0
      if (performance.now() < lockUntil.current) return
      const baseTop = canvas.getBoundingClientRect().top
      const elements = getElements()
      if (elements.length === 0) return

      let index = 0
      for (let i = 0; i < elements.length; i++) {
        const offset = elements[i].getBoundingClientRect().top - baseTop
        if (offset <= ACTIVE_LINE) index = i
        else break
      }

      // 到底了就把最后一节点亮。文末内容不够长时，最后一个标题可能永远
      // 越不过判定线，不加这个兜底，最后一节永远不会高亮。
      const atBottom =
        canvas.scrollTop + canvas.clientHeight >= canvas.scrollHeight - 4
      if (atBottom) index = elements.length - 1

      setActive(index)
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }

    canvas.addEventListener('scroll', onScroll, { passive: true })
    update()
    return () => {
      canvas.removeEventListener('scroll', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [canvasRef, getElements, headings.length, open])

  const jump = (index: number) => {
    const canvas = canvasRef.current
    const el = getElements()[index]
    if (!canvas || !el) return
    const top =
      el.getBoundingClientRect().top -
      canvas.getBoundingClientRect().top +
      canvas.scrollTop -
      JUMP_OFFSET

    lockUntil.current = performance.now() + LOCK_MS
    setActive(index)
    canvas.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
  }

  return (
    <>
      {/* 常驻的收起按钮：与卡片右上角共用同一条边框，展开/收起时做交叉淡入淡出 */}
      <button
        type="button"
        className={`outline-trigger${open ? ' is-open' : ''}`}
        title="展开大纲"
        aria-hidden={open}
        tabIndex={open ? -1 : 0}
        onClick={onToggle}
      >
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M3 4h10M3 8h7M3 12h10"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
      </button>

      <aside className={`outline${open ? ' is-open' : ''}`} aria-hidden={!open}>
        <div className="outline-head">
          <span className="outline-title">大纲</span>
          <button type="button" className="outline-toggle" title="收起大纲" onClick={onToggle}>
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M9.5 3.5L5 8l4.5 4.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>

        {headings.length === 0 ? (
          <div className="outline-empty">
            还没有标题。
            <br />
            在正文里输入 <code>#</code> 加空格，或点工具栏的 H1/H2。
          </div>
        ) : (
          <div className="outline-list">
            {headings.map((heading, index) => (
              <button
                key={`${index}-${heading.level}`}
                type="button"
                data-level={heading.level}
                className={`outline-item${index === active ? ' is-active' : ''}`}
                title={heading.text || '未命名标题'}
                onClick={() => jump(index)}
              >
                {heading.text || '未命名标题'}
              </button>
            ))}
          </div>
        )}
      </aside>
    </>
  )
}
