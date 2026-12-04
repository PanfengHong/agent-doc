import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react'

export interface CanvasView {
  x: number
  y: number
  k: number
}

interface Options {
  /** 画布是否已经渲染出来：内容可能异步就绪，就绪后再居中 */
  ready?: boolean
  minScale?: number
  maxScale?: number
  /** 点阵底纹的格距，用来让底纹跟着视图一起缩放平移 */
  gridSize?: number
  /** 在空白处松开（没有拖动）时触发，通常是取消选中 */
  onBlankClick?: () => void
}

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v))
}

/**
 * 画布视图（缩放 + 平移 + 居中）。
 *
 * 脑图与阶段图共用同一套交互：
 *   - 默认把内容摆到画布正中，窗口尺寸变化时（只要用户没动过）继续居中；
 *   - 滚轮直接缩放，锚点固定在光标处；空白处拖拽平移；
 *   - 子元素带 [data-canvas-zoom] 时不吃滚轮事件（缩放条自己处理）。
 */
export function useCanvasView(
  size: { width: number; height: number },
  {
    ready = true,
    minScale = 0.3,
    maxScale = 2.5,
    gridSize = 16,
    onBlankClick,
  }: Options = {},
) {
  const canvasRef = useRef<HTMLDivElement>(null)
  const sizeRef = useRef(size)
  sizeRef.current = size
  const blankRef = useRef(onBlankClick)
  blankRef.current = onBlankClick
  const [view, setView] = useState<CanvasView>({ x: 0, y: 0, k: 1 })
  const [panning, setPanning] = useState(false)
  const panRef = useRef<{
    id: number
    sx: number
    sy: number
    ox: number
    oy: number
    moved: boolean
  } | null>(null)
  // 用户主动缩放/平移过之后就不再自动回到居中，避免改动内容时视图跳回去
  const movedRef = useRef(false)

  const center = useCallback(() => {
    const el = canvasRef.current
    if (!el) return
    const { width, height } = sizeRef.current
    movedRef.current = false
    setView({
      k: 1,
      x: Math.round((el.clientWidth - width) / 2),
      y: Math.round((el.clientHeight - height) / 2),
    })
  }, [])

  // 画布出现时居中；切换文档由调用方再调一次 center()
  useEffect(() => {
    if (!ready) return
    center()
  }, [center, ready])

  // 窗口/布局尺寸变化时，只要用户没手动缩放平移过就继续居中
  useEffect(() => {
    const el = canvasRef.current
    if (!el || !ready) return
    const ro = new ResizeObserver(() => {
      if (!movedRef.current) center()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [center, ready])

  // React 的 onWheel 是 passive 的，拦不住页面滚动，只能挂原生监听。
  useEffect(() => {
    const el = canvasRef.current
    if (!el || !ready) return

    const onWheel = (e: WheelEvent) => {
      const target = e.target as Element | null
      if (target?.closest('[data-canvas-zoom]')) return
      e.preventDefault()

      const rect = el.getBoundingClientRect()
      const px = e.clientX - rect.left - el.clientLeft
      const py = e.clientY - rect.top - el.clientTop
      movedRef.current = true
      setView((v) => {
        const k = clamp(v.k * Math.exp(-e.deltaY * 0.002), minScale, maxScale)
        if (k === v.k) return v
        const ratio = k / v.k
        // 以光标为锚点缩放：锚点处的内容保持不动
        return { x: px - (px - v.x) * ratio, y: py - (py - v.y) * ratio, k }
      })
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [maxScale, minScale, ready])

  const zoomAt = useCallback(
    (factor: number, px: number, py: number) => {
      movedRef.current = true
      setView((v) => {
        const k = clamp(v.k * factor, minScale, maxScale)
        if (k === v.k) return v
        const ratio = k / v.k
        return { x: px - (px - v.x) * ratio, y: py - (py - v.y) * ratio, k }
      })
    },
    [maxScale, minScale],
  )

  const zoomBy = useCallback(
    (factor: number) => {
      const el = canvasRef.current
      zoomAt(factor, (el?.clientWidth ?? 0) / 2, (el?.clientHeight ?? 0) / 2)
    },
    [zoomAt],
  )

  const stopPan = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = panRef.current
    if (!p || p.id !== e.pointerId) return null
    panRef.current = null
    setPanning(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    return p
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as Element | null
    // 节点、缩放条上的操作不触发平移
    if (target?.closest('[data-canvas-node]') || target?.closest('[data-canvas-zoom]')) return
    panRef.current = {
      id: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      ox: view.x,
      oy: view.y,
      moved: false,
    }
    // 指针捕获是锦上添花：拖到画布外也能继续拖，没有活动指针时忽略即可
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* 合成事件没有真实指针 */
    }
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = panRef.current
    if (!p || p.id !== e.pointerId) return
    const dx = e.clientX - p.sx
    const dy = e.clientY - p.sy
    // 3px 以内仍算点击，超过才算拖拽，保证「点空白取消选中」不被吃掉
    if (!p.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
    p.moved = true
    movedRef.current = true
    setPanning(true)
    setView((v) => ({ ...v, x: p.ox + dx, y: p.oy + dy }))
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = stopPan(e)
    if (p && !p.moved) blankRef.current?.()
  }

  const onPointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    stopPan(e)
  }

  const surfaceStyle: CSSProperties = {
    backgroundSize: `${gridSize * view.k}px ${gridSize * view.k}px`,
    backgroundPosition: `${view.x}px ${view.y}px`,
  }

  const contentStyle: CSSProperties = {
    transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
  }

  return {
    canvasRef,
    view,
    panning,
    center,
    zoomBy,
    minScale,
    maxScale,
    surfaceStyle,
    contentStyle,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel },
  }
}

interface ZoomProps {
  view: CanvasView
  minScale: number
  maxScale: number
  onZoom: (factor: number) => void
  onReset: () => void
}

/** 画布右下角的缩放条，点击百分比回到居中 100% */
export function CanvasZoomControls({ view, minScale, maxScale, onZoom, onReset }: ZoomProps) {
  return (
    <div className="cv-zoom" data-canvas-zoom>
      <button
        type="button"
        className="cv-zoom-btn"
        onClick={() => onZoom(1 / 1.2)}
        disabled={view.k <= minScale}
        title="缩小"
      >
        −
      </button>
      <button
        type="button"
        className="cv-zoom-btn cv-zoom-level"
        onClick={onReset}
        title="重置视图"
      >
        {`${Math.round(view.k * 100)}%`}
      </button>
      <button
        type="button"
        className="cv-zoom-btn"
        onClick={() => onZoom(1.2)}
        disabled={view.k >= maxScale}
        title="放大"
      >
        +
      </button>
    </div>
  )
}
