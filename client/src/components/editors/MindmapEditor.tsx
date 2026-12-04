import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react'
import * as Y from 'yjs'
import type { MindNode } from '../../doctypes'
import { CanvasZoomControls, useCanvasView } from '../canvasView'

interface Props {
  doc: Y.Doc
}

interface Node {
  id: string
  text: string
  parent: string | null
  order: number
}

interface Placed extends Node {
  depth: number
  x: number
  y: number
}

const NODE_W = 168
const NODE_H = 38
const GAP_X = 74
const GAP_Y = 16
const PAD = 32

function newNodeId() {
  return `n-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 树形布局：横向按层级推进，纵向按子树高度分配。
 * 后序算每棵子树需要多高，父节点纵向居中于第一个与最后一个子节点之间。
 */
function layout(root: Node, childrenOf: Map<string, Node[]>): Placed[] {
  const placed: Placed[] = []

  const measure = (id: string): number => {
    const kids = childrenOf.get(id) ?? []
    if (kids.length === 0) return NODE_H
    const total = kids.reduce((sum, k) => sum + measure(k.id), 0)
    return Math.max(NODE_H, total + GAP_Y * (kids.length - 1))
  }

  const place = (node: Node, depth: number, top: number) => {
    const kids = childrenOf.get(node.id) ?? []
    let y: number

    if (kids.length === 0) {
      y = top
    } else {
      let cursor = top
      const centers: number[] = []
      for (const kid of kids) {
        const h = measure(kid.id)
        place(kid, depth + 1, cursor)
        centers.push(cursor + h / 2)
        cursor += h + GAP_Y
      }
      y = (centers[0] + centers[centers.length - 1]) / 2 - NODE_H / 2
    }

    placed.push({
      ...node,
      depth,
      x: PAD + depth * (NODE_W + GAP_X),
      y: PAD + y,
    })
  }

  place(root, 0, 0)
  return placed
}

/**
 * 脑图编辑器。
 *
 * 节点存在 Y.Map 里（id → {text, parent, order}），而不是一棵嵌套 JSON：
 * 嵌套结构改一个节点就要整棵树替换，两人同时编辑必然互相覆盖；
 * 平铺的 Map 让「改 A 的文字」与「给 B 加子节点」是两个独立 key，
 * 可以并发合并。代价是父子关系要自己维护，删除要显式递归。
 */
export function MindmapEditor({ doc }: Props) {
  const nodes = doc.getMap<MindNode>('mindmap')
  const [version, force] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  useEffect(() => {
    const bump = () => force((n) => n + 1)
    nodes.observe(bump)
    return () => nodes.unobserve(bump)
  }, [nodes])

  // Y.Map 不是 React 状态，靠 version 触发重算（节点数量是几十级，全量算得起）
  const list = useMemo(() => {
    return [...nodes.entries()].map(([id, n]) => ({ id, ...n }))
  }, [nodes, version])

  const { root, childrenOf } = useMemo(() => {
    const map = new Map<string, Node[]>()
    let rootNode: Node | null = null
    for (const n of list) {
      if (n.parent === null) {
        rootNode = n
        continue
      }
      if (!nodes.has(n.parent)) continue // 孤环节点（父已被删）不渲染
      const arr = map.get(n.parent) ?? []
      arr.push(n)
      map.set(n.parent, arr)
    }
    for (const arr of map.values()) arr.sort((a, b) => a.order - b.order)
    return { root: rootNode, childrenOf: map }
  }, [list, nodes])

  const placed = useMemo(() => (root ? layout(root, childrenOf) : []), [root, childrenOf])

  const size = useMemo(() => {
    if (placed.length === 0) return { width: 600, height: 320 }
    const maxX = Math.max(...placed.map((n) => n.x)) + NODE_W + PAD
    const maxY = Math.max(...placed.map((n) => n.y)) + NODE_H + PAD
    return { width: Math.max(maxX, 600), height: Math.max(maxY, 320) }
  }, [placed])

  const hasRoot = Boolean(root)

  const {
    canvasRef,
    view,
    panning,
    center: centerView,
    zoomBy,
    minScale,
    maxScale,
    surfaceStyle,
    contentStyle,
    handlers,
  } = useCanvasView(size, {
    ready: hasRoot,
    onBlankClick: () => setSelected(null),
  })

  // 切到另一篇脑图时回到居中并清掉选中（layout effect 避免先闪一帧旧位置）
  useLayoutEffect(() => {
    if (!hasRoot) return
    setSelected(null)
    setEditing(null)
    centerView()
  }, [centerView, doc, hasRoot])

  const addChild = useCallback(() => {
    const parent = selected ?? root?.id
    if (!parent) return
    const siblings = childrenOf.get(parent) ?? []
    const order = siblings.reduce((m, s) => Math.max(m, s.order), -1) + 1
    const id = newNodeId()
    nodes.set(id, { text: '新节点', parent, order })
    setSelected(id)
    setEditing(id)
    setDraft('新节点')
  }, [childrenOf, nodes, root, selected])

  const addSibling = useCallback(() => {
    if (!selected) return
    const node = nodes.get(selected)
    if (!node || node.parent === null) return // 根节点没有兄弟
    const siblings = childrenOf.get(node.parent) ?? []
    const order = siblings.reduce((m, s) => Math.max(m, s.order), -1) + 1
    const id = newNodeId()
    nodes.set(id, { text: '新节点', parent: node.parent, order })
    setSelected(id)
    setEditing(id)
    setDraft('新节点')
  }, [childrenOf, nodes, selected])

  const removeSelected = useCallback(() => {
    if (!selected) return
    const target = nodes.get(selected)
    if (!target || target.parent === null) return

    // 删节点要把整棵子树一起删，否则子孙会变成孤环挂在画布外
    const doomed: string[] = []
    const walk = (id: string) => {
      doomed.push(id)
      for (const kid of childrenOf.get(id) ?? []) walk(kid.id)
    }
    walk(selected)

    doc.transact(() => {
      for (const id of doomed) nodes.delete(id)
    })
    setSelected(target.parent)
    setEditing(null)
  }, [childrenOf, doc, nodes, selected])

  // 同层级内的位置（0 起），供上移/下移判断边界；根节点没有兄弟，返回 null
  const siblingPos = useMemo(() => {
    if (!selected) return null
    const node = nodes.get(selected)
    if (!node || node.parent === null) return null
    const siblings = childrenOf.get(node.parent) ?? []
    const index = siblings.findIndex((s) => s.id === selected)
    if (index < 0) return null
    return { index, count: siblings.length }
  }, [childrenOf, nodes, selected])

  /**
   * 上移 / 下移：只调整同层兄弟的 order，整层重排成 0..n-1 再交换两位。
   * 这样即使并发编辑留下了重复 order，也能被顺带纠正。
   */
  const moveSelected = useCallback(
    (dir: -1 | 1) => {
      if (!selected) return
      const node = nodes.get(selected)
      if (!node || node.parent === null) return
      const ids = (childrenOf.get(node.parent) ?? []).map((s) => s.id)
      const from = ids.indexOf(selected)
      const to = from + dir
      if (from < 0 || to < 0 || to >= ids.length) return

      ;[ids[from], ids[to]] = [ids[to], ids[from]]
      doc.transact(() => {
        ids.forEach((id, order) => {
          const n = nodes.get(id)
          if (n && n.order !== order) nodes.set(id, { ...n, order })
        })
      })
    },
    [childrenOf, doc, nodes, selected],
  )

  const commit = (id: string) => {
    const node = nodes.get(id)
    if (!node) return
    const text = draft.trim()
    if (text && text !== node.text) nodes.set(id, { ...node, text })
    setEditing(null)
  }

  // 全局快捷键：选中节点时 Tab 加子节点、Enter 加兄弟、Alt+↑/↓ 调序、Delete 删除。
  // 正在编辑文字时不接管——那时 Tab 和 Enter 属于输入框。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing) return
      const target = e.target as HTMLElement | null
      if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return
      if (!selected) return

      if (e.key === 'Tab') {
        e.preventDefault()
        addChild()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        addSibling()
      } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        moveSelected(e.key === 'ArrowUp' ? -1 : 1)
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        removeSelected()
      } else if (e.key === 'F2') {
        e.preventDefault()
        const node = nodes.get(selected)
        if (node) {
          setDraft(node.text)
          setEditing(selected)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [addChild, addSibling, editing, moveSelected, nodes, removeSelected, selected])

  if (!root) {
    return <div className="mm-empty">这篇脑图没有根节点</div>
  }

  return (
    <div className="mm-editor">
      <div className="mm-toolbar">
        <button
          type="button"
          className="mm-btn"
          onClick={addChild}
          disabled={!selected}
          title="Tab"
        >
          加子节点
        </button>
        <button
          type="button"
          className="mm-btn"
          onClick={addSibling}
          disabled={!selected || nodes.get(selected)?.parent === null}
          title="Enter"
        >
          加同级
        </button>
        <button
          type="button"
          className="mm-btn"
          onClick={() => moveSelected(-1)}
          disabled={!siblingPos || siblingPos.index === 0}
          title="Alt+↑"
        >
          上移
        </button>
        <button
          type="button"
          className="mm-btn"
          onClick={() => moveSelected(1)}
          disabled={!siblingPos || siblingPos.index === siblingPos.count - 1}
          title="Alt+↓"
        >
          下移
        </button>
        <button
          type="button"
          className="mm-btn is-danger"
          onClick={removeSelected}
          disabled={!selected || nodes.get(selected)?.parent === null}
          title="Delete"
        >
          删除
        </button>
        <span className="mm-hint">
          Tab 加子节点 · Enter 加同级 · Alt+↑/↓ 调序 · 双击改文字 · 空白处拖拽平移 · 滚轮缩放
        </span>
      </div>

      <div
        ref={canvasRef}
        className={panning ? 'mm-canvas is-panning' : 'mm-canvas'}
        style={surfaceStyle}
        {...handlers}
      >
        <div
          className="mm-inner"
          style={{ width: size.width, height: size.height, ...contentStyle }}
        >
          <svg className="mm-links" width={size.width} height={size.height}>
            {placed.map((node) => {
              if (!node.parent) return null
              const parent = placed.find((p) => p.id === node.parent)
              if (!parent) return null
              const x1 = parent.x + NODE_W
              const y1 = parent.y + NODE_H / 2
              const x2 = node.x
              const y2 = node.y + NODE_H / 2
              const mid = (x1 + x2) / 2
              return (
                <path
                  key={`e-${node.id}`}
                  d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
                  className="mm-link"
                />
              )
            })}
          </svg>

          {placed.map((node) => {
            const isRoot = node.parent === null
            const cls = [
              'mm-node',
              isRoot ? 'is-root' : '',
              node.id === selected ? 'is-selected' : '',
              node.depth === 1 ? 'is-l1' : '',
            ]
              .filter(Boolean)
              .join(' ')

            return (
              <div
                key={node.id}
                className={cls}
                style={{ left: node.x, top: node.y, width: NODE_W, height: NODE_H }}
                data-node-id={node.id}
                data-canvas-node
                onClick={(e) => {
                  e.stopPropagation()
                  setSelected(node.id)
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  setDraft(node.text)
                  setEditing(node.id)
                }}
              >
                {editing === node.id ? (
                  <input
                    className="mm-input"
                    autoFocus
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={() => commit(node.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        commit(node.id)
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        setEditing(null)
                      }
                      e.stopPropagation()
                    }}
                  />
                ) : (
                  <span className="mm-text" title={node.text}>
                    {node.text}
                  </span>
                )}
              </div>
            )
          })}
        </div>

        <CanvasZoomControls
          view={view}
          minScale={minScale}
          maxScale={maxScale}
          onZoom={zoomBy}
          onReset={centerView}
        />
      </div>
    </div>
  )
}
