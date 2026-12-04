import { useEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'

interface Props {
  doc: Y.Doc
}

const DEFAULT_TITLE = '未命名文档'

/**
 * 标题存在 Y.Map 里而不是文档正文中，这样它同样会实时同步，
 * 又不会干扰编辑器的 Schema。
 *
 * 两个容易踩的坑：
 * 1. 没有标题时用 placeholder，而不是把默认值塞进 value——
 *    否则「未命名文档」会变成可编辑的正文，用户接着打字就会得到
 *    「未命名文档1」这种意外标题（真实发生过）。
 * 2. observe 之后必须立刻读一次当前值。useState 初始化发生在首次渲染，
 *    observe 订阅发生在渲染之后的 effect；如果远端 sync 恰好落在这两步之间，
 *    事件触发时还没有监听者，标题就会永远停在旧值。
 */
export function TitleInput({ doc }: Props) {
  const meta = doc.getMap<string>('meta')
  const [title, setTitle] = useState(() => meta.get('title') ?? '')
  const writing = useRef(false)

  useEffect(() => {
    const sync = () => {
      if (writing.current) return
      setTitle(meta.get('title') ?? '')
    }
    meta.observe(sync)
    // 兜住订阅前就已到达的远端变更
    sync()
    return () => meta.unobserve(sync)
  }, [meta])

  return (
    <input
      className="doc-title"
      value={title}
      placeholder={DEFAULT_TITLE}
      spellCheck={false}
      onChange={(e) => {
        writing.current = true
        setTitle(e.target.value)
        meta.set('title', e.target.value)
        writing.current = false
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          document.querySelector<HTMLElement>('.doc-prose')?.focus()
        }
      }}
    />
  )
}
