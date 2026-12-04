import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import * as Y from 'yjs'
import type { StageNode } from '../../doctypes'
import { CanvasZoomControls, useCanvasView } from '../canvasView'

interface Props {
  doc: Y.Doc
}

interface Node extends StageNode {
  id: string
}

interface PlacedBranch {
  id: string
  text: string
  order: number
  x: number
  y: number
}

interface PlacedMain {
  id: string
  text: string
  order: number
  x: number
  cx: number
  /** 分支朝下还是朝上：相邻主节点一上一下错开 */
  up: boolean
  branches: PlacedBranch[]
}

interface Layout {
  placed: PlacedMain[]
  axisY: number
  size: { width: number; height: number }
}

const MAIN_W = 176
const MAIN_H = 46
const BRANCH_W = 208
const BRANCH_H = 34
const COL_GAP = 34
const PAD_X = 40
const PAD_Y = 40
const STEM = 32
const BRANCH_GAP = 10
/** 主干到分支卡片左边缘的短枝长度 */
const TWIG = 22
/** 每列的推进距离：主节点右半 + 短枝 + 卡片 + 列间距 */
const PITCH = MAIN_W / 2 + TWIG + BRANCH_W + COL_GAP

function newNodeId() {
  return `t-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 阶段图布局：主节点沿水平轴从左到右排开，分支竖直堆叠在主节点一侧，
 * 相邻主节点的分支一上一下错开，避免整条轴被长分支压得头重脚轻。
 * 每个主节点垂直伸出一条主干，分支再从主干上分出短枝，主干不拐弯。
 */
function layout(mains: Node[], childrenOf: Map<string, Node[]>): Layout {
  const columns = mains.map((main, index) => {
    const kids = childrenOf.get(main.id) ?? []
    const height = kids.length ? kids.length * BRANCH_H + (kids.length - 1) * BRANCH_GAP : 0
    return {
      main,
      index,
      kids,
      up: index % 2 === 1,
      // 有分支时还要留出和卡片之间的 STEM 间距
      extent: height ? height + STEM : 0,
    }
  })

  const upDepth = Math.max(0, ...columns.filter((c) => c.up).map((c) => c.extent))
  const downDepth = Math.max(0, ...columns.filter((c) => !c.up).map((c) => c.extent))
  const axisY = PAD_Y + MAIN_H / 2 + upDepth

  const placed: PlacedMain[] = columns.map((col) => {
    const cx = PAD_X + MAIN_W / 2 + col.index * PITCH
    const branches = col.kids.map((b, i) => ({
      id: b.id,
      text: b.text,
      order: b.order,
      // 卡片留在主干右侧，主干才是一条不被卡片挡住的直线
      x: cx + TWIG,
      y: col.up
        ? axisY - MAIN_H / 2 - STEM - BRANCH_H - i * (BRANCH_H + BRANCH_GAP)
        : axisY + MAIN_H / 2 + STEM + i * (BRANCH_H + BRANCH_GAP),
    }))
    return {
      id: col.main.id,
      text: col.main.text,
      order: col.main.order,
      x: cx - MAIN_W / 2,
      cx,
      up: col.up,
      branches,
    }
  })

  const width = Math.max(
    PAD_X * 2 + MAIN_W + Math.max(0, placed.length - 1) * PITCH + TWIG + BRANCH_W,
    760,
  )
  const height = Math.max(axisY + MAIN_H / 2 + downDepth + PAD_Y, 360)
  return { placed, axisY, size: { width, height } }
}

/**
 * 阶段图编辑器。
 *
 * 数据与脑图同构：平铺 Y.Map（id → {text, parent, order}），root 隐藏，
 * 挂在 root 下的是水平轴上的主节点，挂在主节点下的是它的分支。
 * 平铺结构让「改文字」「加分支」是独立 key，多人并发不会互相覆盖。
 */
export function StageEditor({ doc }: Props) {
  const nodes = doc.getMap<StageNode>('stage')
  const [version, force] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  useEffect(() => {
    const bump = () => force((n) => n + 1)
    nodes.observe(bump)
    return () => nodes.unobserve(bump)
  }, [nodes])

  const list = useMemo(() => {
    return [...nodes.entries()].map(([id, n]) => ({ id, ...n }))
  }, [nodes, version])

  const { root, mains, childrenOf } = useMemo(() => {
    const map = new Map<string, Node[]>()
    let rootNode: Node | null = null
    for (const n of list) {
      if (n.parent === null) {
        rootNode = n
        continue
      }
      if (!nodes.has(n.parent)) continue
      const arr = map.get(n.parent) ?? []
      arr.push(n)
      map.set(n.parent, arr)
    }
    for (const arr of map.values()) arr.sort((a, b) => a.order - b.order)
    return {
      root: rootNode,
      mains: rootNode ? map.get(rootNode.id) ?? [] : [],
      childrenOf: map,
    }
  }, [list, nodes])

  const { placed, axisY, size } = useMemo(() => layout(mains, childrenOf), [mains, childrenOf])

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

  // 切到另一篇阶段图时回到居中并清掉选中
  useLayoutEffect(() => {
    if (!hasRoot) return
    setSelected(null)
    setEditing(null)
    centerView()
  }, [centerView, doc, hasRoot])

  const appendNode = useCallback(
    (parent: string, text: string) => {
      const siblings = childrenOf.get(parent) ?? []
      const order = siblings.reduce((m, s) => Math.max(m, s.order), -1) + 1
      const id = newNodeId()
      nodes.set(id, { text, parent, order })
      setSelected(id)
      setEditing(id)
      setDraft(text)
    },
    [childrenOf, nodes],
  )

  // Tab：主节点下加分支；选中分支时给同一条主节点再加一个分支；没选中就加主节点
  const addChild = useCallback(() => {
    if (!root) return
    const node = selected ? nodes.get(selected) : null
    if (!node || node.parent === null) {
      appendNode(root.id, '新阶段')
      return
    }
    appendNode(node.parent === root.id ? selected! : node.parent, '新分支')
  }, [appendNode, nodes, root, selected])

  // Enter：加同级；主节点加在主节点后面，分支加在分支后面
  const addSibling = useCallback(() => {
    if (!root) return
    const node = selected ? nodes.get(selected) : null
    if (!node || node.parent === null) {
      appendNode(root.id, '新阶段')
      return
    }
    appendNode(node.parent, node.parent === root.id ? '新阶段' : '新分支')
  }, [appendNode, nodes, root, selected])

  const removeSelected = useCallback(() => {
    if (!selected) return
    const target = nodes.get(selected)
    if (!target || target.parent === null) return // 隐藏的 root 不能删

    // 删主节点要把它的分支一起删，避免留下挂不到轴上的孤儿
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

  // 同层位置（主节点按轴上的先后，分支按上下顺序）
  const siblingPos = useMemo(() => {
    if (!selected) return null
    const node = nodes.get(selected)
    if (!node || node.parent === null) return null
    const siblings = childrenOf.get(node.parent) ?? []
    const index = siblings.findIndex((s) => s.id === selected)
    if (index < 0) return null
    return { index, count: siblings.length }
  }, [childrenOf, nodes, selected])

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

  const startEdit = (id: string, text: string) => {
    setDraft(text)
    setEditing(id)
  }

  // 全局快捷键：Tab 加子级、Enter 加同级、Alt+方向键调序、Delete 删除、F2 改文字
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
      } else if (
        e.altKey &&
        (e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown')
      ) {
        e.preventDefault()
        const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown'
        moveSelected(forward ? 1 : -1)
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        removeSelected()
      } else if (e.key === 'F2') {
        e.preventDefault()
        const node = nodes.get(selected)
        if (node) startEdit(selected, node.text)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [addChild, addSibling, editing, moveSelected, nodes, removeSelected, selected])

  if (!root) {
    return <div className="stage-empty">这篇阶段图还没有主线</div>
  }

  const selectedNode = selected ? nodes.get(selected) : null
  const canMoveBack = Boolean(siblingPos && siblingPos.index > 0)
  const canMoveForward = Boolean(siblingPos && siblingPos.index < siblingPos.count - 1)

  // 轴线从第一个主节点的右边缘起，到最后一个主节点的左边缘止
  const axisStart = placed.length ? placed[0].x + MAIN_W : 0
  const axisEnd = placed.length ? placed[placed.length - 1].x : 0

  const nodeClass = (id: string, base: string) =>
    [base, selected === id ? 'is-selected' : '', editing === id ? 'is-editing' : '']
      .filter(Boolean)
      .join(' ')

  const renderText = (id: string, text: string, main = false) =>
    editing === id ? (
      <input
        className="stage-input"
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => commit(id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit(id)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            setEditing(null)
          }
          e.stopPropagation()
        }}
      />
    ) : (
      <span className="stage-text" title={text}>
        {text || (main ? '未命名阶段' : '未命名分支')}
      </span>
    )

  return (
    <div className="stage-editor">
      <div className="stage-toolbar">
        <button type="button" className="stage-btn" onClick={() => appendNode(root.id, '新阶段')}>
          加主节点
        </button>
        <button
          type="button"
          className="stage-btn"
          onClick={addChild}
          disabled={!selectedNode || selectedNode.parent === null}
          title="Tab"
        >
          加分支
        </button>
        <button
          type="button"
          className="stage-btn"
          onClick={() => moveSelected(-1)}
          disabled={!canMoveBack}
          title="Alt+← / Alt+↑"
        >
          前移
        </button>
        <button
          type="button"
          className="stage-btn"
          onClick={() => moveSelected(1)}
          disabled={!canMoveForward}
          title="Alt+→ / Alt+↓"
        >
          后移
        </button>
        <button
          type="button"
          className="stage-btn is-danger"
          onClick={removeSelected}
          disabled={!selectedNode || selectedNode.parent === null}
          title="Delete"
        >
          删除
        </button>
        <span className="stage-hint">
          Tab 加分支 · Enter 加同级 · Alt+方向键调序 · 双击改文字 · 拖拽平移 · 滚轮缩放
        </span>
      </div>

      <div
        ref={canvasRef}
        className={panning ? 'stage-canvas is-panning' : 'stage-canvas'}
        style={surfaceStyle}
        {...handlers}
      >
        <div
          className="stage-inner"
          style={{ width: size.width, height: size.height, ...contentStyle }}
        >
          <svg className="stage-links" width={size.width} height={size.height}>
            {/* 主轴只在首尾主节点之间，两端贴着节点边缘，不向外溢出 */}
            {axisEnd > axisStart && (
              <line x1={axisStart} y1={axisY} x2={axisEnd} y2={axisY} className="stage-axis" />
            )}
            {placed.map((main) => {
              if (main.branches.length === 0) return null
              const dir = main.up ? -1 : 1
              const from = axisY + (dir * MAIN_H) / 2
              const last = main.branches[main.branches.length - 1]
              const tip = last.y + BRANCH_H / 2
              return (
                <g key={`spine-${main.id}`}>
                  {/* 主干：从主节点垂直往上或往下，一条直线走到最外一条分支 */}
                  <line
                    x1={main.cx}
                    y1={from}
                    x2={main.cx}
                    y2={tip}
                    className="stage-spine"
                  />
                  {/* 短枝：从主干水平伸到每条分支的左边 */}
                  {main.branches.map((branch) => (
                    <line
                      key={`twig-${branch.id}`}
                      x1={main.cx}
                      y1={branch.y + BRANCH_H / 2}
                      x2={branch.x}
                      y2={branch.y + BRANCH_H / 2}
                      className="stage-twig"
                    />
                  ))}
                </g>
              )
            })}
          </svg>

          {placed.map((main, index) => (
            <Fragment key={main.id}>
              <div
                className={nodeClass(main.id, 'stage-node is-main')}
                style={{ left: main.x, top: axisY - MAIN_H / 2, width: MAIN_W, height: MAIN_H }}
                data-canvas-node
                data-stage-id={main.id}
                onClick={(e) => {
                  e.stopPropagation()
                  setSelected(main.id)
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  startEdit(main.id, main.text)
                }}
              >
                <span className="stage-index">{String(index + 1).padStart(2, '0')}</span>
                {renderText(main.id, main.text, true)}
              </div>

              {main.branches.map((branch) => (
                <div
                  key={branch.id}
                  className={nodeClass(branch.id, 'stage-node is-branch')}
                  style={{ left: branch.x, top: branch.y, width: BRANCH_W, height: BRANCH_H }}
                  data-canvas-node
                  data-stage-id={branch.id}
                  onClick={(e) => {
                    e.stopPropagation()
                    setSelected(branch.id)
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    startEdit(branch.id, branch.text)
                  }}
                >
                  {renderText(branch.id, branch.text)}
                </div>
              ))}
            </Fragment>
          ))}

          {placed.length === 0 && <div className="stage-placeholder">点「加主节点」开始第一条主线</div>}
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
