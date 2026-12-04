import type { Editor } from '@tiptap/react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

interface ItemProps {
  active?: boolean
  disabled?: boolean
  title: string
  onClick: () => void
  children: ReactNode
}

/**
 * 工具栏按钮。
 *
 * 事件用原生监听而不是 React 的 onClick：气泡工具条是 position:fixed 的
 * 浮层，格式面板是下拉卡片，两类场景统一用原生监听行为最一致。
 * onClick 走 ref 中转，避免每帧重绑监听。
 */
function Item({ active, disabled, title, onClick, children }: ItemProps) {
  const ref = useRef<HTMLButtonElement>(null)
  const onClickRef = useRef(onClick)
  onClickRef.current = onClick

  useEffect(() => {
    const el = ref.current
    if (!el) return
    // mousedown 阻止默认行为：否则点击按钮会让编辑器失焦、选区塌陷，命令落空
    const onDown = (e: MouseEvent) => e.preventDefault()
    const onClickNative = (e: MouseEvent) => {
      e.preventDefault()
      onClickRef.current()
    }
    el.addEventListener('mousedown', onDown)
    el.addEventListener('click', onClickNative)
    return () => {
      el.removeEventListener('mousedown', onDown)
      el.removeEventListener('click', onClickNative)
    }
  }, [])

  return (
    <button
      ref={ref}
      type="button"
      className={`tb-btn${active ? ' is-active' : ''}`}
      disabled={disabled}
      title={title}
    >
      {children}
    </button>
  )
}

interface Cmd {
  key: string
  title: string
  label: ReactNode
  active?: boolean
  disabled?: boolean
  run: () => void
}

/** 编辑器状态在 React 之外变化，靠订阅事务强制重渲染，否则按钮高亮永远停在第一帧 */
function useEditorTick(editor: Editor | null) {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!editor) return
    const bump = () => setTick((n) => n + 1)
    editor.on('transaction', bump)
    editor.on('selectionUpdate', bump)
    return () => {
      editor.off('transaction', bump)
      editor.off('selectionUpdate', bump)
    }
  }, [editor])
}

function inlineCommands(editor: Editor): Cmd[] {
  const chain = () => editor.chain().focus()
  return [
    {
      key: 'bold',
      title: '加粗（Ctrl+B）',
      label: <span className="tb-bold">B</span>,
      active: editor.isActive('bold'),
      run: () => chain().toggleBold().run(),
    },
    {
      key: 'italic',
      title: '斜体（Ctrl+I）',
      label: <span className="tb-italic">I</span>,
      active: editor.isActive('italic'),
      run: () => chain().toggleItalic().run(),
    },
    {
      key: 'strike',
      title: '删除线',
      label: <span className="tb-strike">S</span>,
      active: editor.isActive('strike'),
      run: () => chain().toggleStrike().run(),
    },
    {
      key: 'code',
      title: '行内代码',
      label: <span className="tb-mono">&lt;/&gt;</span>,
      active: editor.isActive('code'),
      run: () => chain().toggleCode().run(),
    },
  ]
}

function blockCommands(editor: Editor): Cmd[] {
  const chain = () => editor.chain().focus()
  return [
    {
      key: 'paragraph',
      title: '正文',
      label: <span className="tb-text">正文</span>,
      active: editor.isActive('paragraph'),
      run: () => chain().setParagraph().run(),
    },
    {
      key: 'h1',
      title: '标题 1',
      label: <span className="tb-h1">H1</span>,
      active: editor.isActive('heading', { level: 1 }),
      run: () => chain().toggleHeading({ level: 1 }).run(),
    },
    {
      key: 'h2',
      title: '标题 2',
      label: <span className="tb-h2">H2</span>,
      active: editor.isActive('heading', { level: 2 }),
      run: () => chain().toggleHeading({ level: 2 }).run(),
    },
  ]
}

function listCommands(editor: Editor): Cmd[] {
  const chain = () => editor.chain().focus()
  return [
    {
      key: 'bulletList',
      title: '无序列表',
      label: <span className="tb-icon">•</span>,
      active: editor.isActive('bulletList'),
      run: () => chain().toggleBulletList().run(),
    },
    {
      key: 'orderedList',
      title: '有序列表',
      label: <span className="tb-icon">1.</span>,
      active: editor.isActive('orderedList'),
      run: () => chain().toggleOrderedList().run(),
    },
    {
      key: 'blockquote',
      title: '引用',
      label: <span className="tb-icon">❝</span>,
      active: editor.isActive('blockquote'),
      run: () => chain().toggleBlockquote().run(),
    },
    {
      key: 'codeBlock',
      title: '代码块',
      label: <span className="tb-mono">{'{ }'}</span>,
      active: editor.isActive('codeBlock'),
      run: () => chain().toggleCodeBlock().run(),
    },
  ]
}

function moreCommands(editor: Editor): Cmd[] {
  return [
    {
      key: 'hr',
      title: '分割线',
      label: <span className="tb-icon">—</span>,
      run: () => editor.chain().focus().setHorizontalRule().run(),
    },
    {
      key: 'undo',
      title: '撤销（Ctrl+Z）',
      label: <span className="tb-icon">↶</span>,
      disabled: !editor.can().undo(),
      run: () => editor.chain().focus().undo().run(),
    },
    {
      key: 'redo',
      title: '重做（Ctrl+Shift+Z）',
      label: <span className="tb-icon">↷</span>,
      disabled: !editor.can().redo(),
      run: () => editor.chain().focus().redo().run(),
    },
  ]
}

function Row({ items }: { items: Cmd[] }) {
  return (
    <div className="tb-group">
      {items.map((c) => (
        <Item
          key={c.key}
          title={c.title}
          active={c.active}
          disabled={c.disabled}
          onClick={c.run}
        >
          {c.label}
        </Item>
      ))}
    </div>
  )
}

function Section({ caption, items }: { caption: string; items: Cmd[] }) {
  return (
    <div className="format-section">
      <span className="format-caption">{caption}</span>
      <Row items={items} />
    </div>
  )
}

/** 气泡与选区顶端的间距 */
const BUBBLE_OFFSET = 10

/**
 * 气泡工具栏：选中文字时才浮现，浮在选区上方。
 *
 * 不用 Tiptap 的 BubbleMenu（tippy 实现）：它会接管 React 渲染的 DOM——
 * 插件销毁时直接 element.remove()，React 卸载时 removeChild 就会抛
 * NotFoundError，切换文档/类型时必现。这里自己用 coordsAtPos 算选区
 * 坐标，气泡留在 React 树内（position:fixed 只是视觉脱离文档流），
 * 生命周期完全归 React 管。
 *
 * 平滑弹出的三个要点：
 * 1. 拖选期间不弹——按住鼠标拖着走的每一步都会改选区，气泡要是实时跟随
 *    就会一路乱跳；等 mouseup 后 ProseMirror 把选区落成事务再弹（飞书同理）。
 * 2. 先隐藏再测量——气泡宽度要量出来才能居中定位，若先按估算位置渲染，
 *    下一帧再瞬移，视觉上就是「闪一下」。首帧用 visibility:hidden 挂载，
 *    测准坐标后一次性显现。
 * 3. 出现走 CSS 动画——元素从 null 重新挂载时自动播放，淡入代替硬切。
 */
export function BubbleFormatBar({ editor }: { editor: Editor | null }) {
  // shown=false 表示已挂载但还在测量中（隐藏态），量完才置 true
  const [pos, setPos] = useState<{ left: number; top: number; shown: boolean } | null>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)

  const update = useCallback(() => {
    if (!editor || editor.isDestroyed) return
    const { state, view } = editor
    const { empty } = state.selection
    const shouldShow =
      !empty &&
      !dragging.current &&
      !editor.isActive('codeBlock') &&
      editor.isEditable
    if (!shouldShow) {
      setPos(null)
      return
    }

    const coords = view.coordsAtPos(state.selection.from)
    // 已显示就保持原位（下面 rAF 里精调），未显示则以隐藏态挂载用于测量
    setPos((prev) =>
      prev && prev.shown
        ? prev
        : { left: coords.left, top: coords.top, shown: false },
    )

    // 测量后精确定位（气泡实际宽度要 clamp，否则贴右边会被截断）
    requestAnimationFrame(() => {
      const bar = barRef.current
      if (!bar) return
      const rect = bar.getBoundingClientRect()
      const left = Math.min(
        Math.max(coords.left - rect.width / 2, 12),
        window.innerWidth - rect.width - 12,
      )
      let top = coords.top - rect.height - BUBBLE_OFFSET
      if (top < 8) {
        // 顶端放不下就掉到选区下方
        const bottom = view.coordsAtPos(state.selection.to).bottom
        top = bottom + BUBBLE_OFFSET
      }
      setPos({ left, top, shown: true })
    })
  }, [editor])

  // 选区/事务/滚动都会改变选区的视口位置，全都要重算
  useEffect(() => {
    if (!editor) return
    const dom = editor.view.dom

    const onDown = () => {
      dragging.current = true
    }
    const onUp = () => {
      if (!dragging.current) return
      dragging.current = false
      // mouseup 时 ProseMirror 才把拖出来的 DOM 选区落成事务，下一帧再算
      requestAnimationFrame(update)
    }

    editor.on('transaction', update)
    editor.on('selectionUpdate', update)
    editor.on('focus', update)
    dom.addEventListener('mousedown', onDown)
    window.addEventListener('mouseup', onUp)
    // 兜底：在编辑器按下后切走窗口（Alt+Tab）等场景收不到 mouseup，
    // 门控必须复位，否则气泡会被永久卡在「拖选中」而再也不弹。
    window.addEventListener('blur', onUp)
    const onScroll = () => {
      requestAnimationFrame(update)
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    update()
    return () => {
      editor.off('transaction', update)
      editor.off('selectionUpdate', update)
      editor.off('focus', update)
      dom.removeEventListener('mousedown', onDown)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onUp)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [editor, update])

  if (!editor || !pos) return null

  return (
    <div
      ref={barRef}
      className="bubble-toolbar"
      style={{
        left: pos.left,
        top: pos.top,
        visibility: pos.shown ? 'visible' : 'hidden',
      }}
      data-role="bubble-toolbar"
    >
      <Row items={inlineCommands(editor)} />
      <span className="tb-divider" />
      <Row items={blockCommands(editor)} />
      <span className="tb-divider" />
      <Row items={listCommands(editor)} />
    </div>
  )
}

/**
 * 顶栏的「Aa 格式」入口：完整命令面板。
 * 没有选区（比如想把当前空行变成标题）时，气泡工具栏不会出现，
 * 这时候从这里取命令。
 */
export function FormatMenu({ editor }: { editor: Editor | null }) {
  useEditorTick(editor)
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!editor) return null

  return (
    <div className="format-menu" ref={wrapRef}>
      <button
        type="button"
        className={`format-trigger${open ? ' is-open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="true"
        aria-expanded={open}
        title="格式与插入"
        data-role="format-trigger"
      >
        <span className="format-trigger-a">Aa</span>
        <span className="format-trigger-label">格式</span>
      </button>

      {open && (
        <div className="format-panel" role="menu" data-role="format-panel">
          <Section caption="文字" items={inlineCommands(editor)} />
          <Section caption="段落" items={blockCommands(editor)} />
          <Section caption="列表" items={listCommands(editor)} />
          <Section caption="其他" items={moreCommands(editor)} />
          <div className="format-hint">选中文字也会就近弹出常用格式</div>
        </div>
      )}
    </div>
  )
}
