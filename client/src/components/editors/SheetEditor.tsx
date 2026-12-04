import { useCallback, useEffect, useMemo, useState } from 'react'
import * as Y from 'yjs'

interface Props {
  doc: Y.Doc
}

const colName = (index: number): string => {
  let n = index
  let s = ''
  do {
    s = String.fromCharCode(65 + (n % 26)) + s
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return s
}

const colIndex = (name: string): number => {
  let n = 0
  for (const ch of name.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n))
}

function formatNumber(n: number) {
  if (!Number.isFinite(n)) return '#ERR'
  if (Number.isInteger(n)) return String(n)
  return String(Math.round(n * 1000) / 1000)
}

/**
 * 表格求值器。
 *
 * 支持两种引用：单格 A1、区间 A1:B3，以及 SUM/AVG/MIN/MAX 四个聚合。
 * 求值前会把表达式里的引用全部替换成数字，再校验剩余字符只含
 * 数字与四则运算，最后才交给 Function —— 不校验就等于把任意代码
 * 塞进 eval，任何人打开这篇表格都会执行它。
 */
function createEvaluator(raw: (r: number, c: number) => string) {
  const cache = new Map<string, string>()
  const visiting = new Set<string>()

  const valueOf = (r: number, c: number): number => {
    const key = `${r}:${c}`
    const text = raw(r, c).trim()
    if (!text.startsWith('=')) {
      if (text === '') return 0
      const n = Number(text.replace(/,/g, ''))
      return Number.isFinite(n) ? n : 0
    }
    if (visiting.has(key)) return Number.NaN // 循环引用
    visiting.add(key)
    try {
      return evalFormula(text.slice(1))
    } finally {
      visiting.delete(key)
    }
  }

  const parseRef = (ref: string): [number, number] | null => {
    const m = /^([A-Za-z]+)(\d+)$/.exec(ref)
    if (!m) return null
    return [Number(m[2]) - 1, colIndex(m[1])]
  }

  const evalFormula = (expr: string): number => {
    let out = expr

    // 聚合函数：先展开区间
    out = out.replace(
      /(SUM|AVG|MIN|MAX)\(\s*([A-Za-z]+\d+)\s*:\s*([A-Za-z]+\d+)\s*\)/gi,
      (_m, fn: string, a: string, b: string) => {
        const p1 = parseRef(a)
        const p2 = parseRef(b)
        if (!p1 || !p2) return 'NaN'
        const [r1, c1] = p1
        const [r2, c2] = p2
        const values: number[] = []
        for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
          for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
            values.push(valueOf(r, c))
          }
        }
        const nums = values.filter((v) => Number.isFinite(v))
        const name = fn.toUpperCase()
        if (name === 'SUM') return String(nums.reduce((s, v) => s + v, 0))
        if (name === 'AVG') return String(nums.length ? nums.reduce((s, v) => s + v, 0) / nums.length : 0)
        if (name === 'MIN') return String(nums.length ? Math.min(...nums) : 0)
        return String(nums.length ? Math.max(...nums) : 0)
      },
    )

    // 单格引用
    out = out.replace(/[A-Za-z]+\d+/g, (ref) => {
      const p = parseRef(ref)
      if (!p) return 'NaN'
      return String(valueOf(p[0], p[1]))
    })

    // 只允许数字与四则运算，拦住注入
    if (!/^[\d+\-*/().\sNaN]+$/.test(out)) return Number.NaN
    if (out.includes('NaN')) return Number.NaN
    try {
      // eslint-disable-next-line no-new-func
      const result = Function(`"use strict"; return (${out})`)() as unknown
      return typeof result === 'number' ? result : Number.NaN
    } catch {
      return Number.NaN
    }
  }

  const display = (r: number, c: number): string => {
    const key = `${r}:${c}`
    const cached = cache.get(key)
    if (cached !== undefined) return cached

    const text = raw(r, c)
    let out = text
    if (text.trim().startsWith('=')) {
      const v = valueOf(r, c)
      out = formatNumber(v)
    }
    cache.set(key, out)
    return out
  }

  return { display, valueOf }
}

/**
 * 表格文档。
 *
 * 单元格按 `${row}:${col}` 平铺进 Y.Map，而不是二维数组：
 * 数组要改一个格子就得整表替换，协同合并会把别人的修改覆盖掉；
 * 平铺后每个格子是一个独立 key，各改各的互不干扰。
 * 行列数单独放一个 Map，扩表不会动到已有单元格。
 */
export function SheetEditor({ doc }: Props) {
  const shape = doc.getMap<number>('sheet-shape')
  const cells = doc.getMap<string>('sheet-cells')
  const [version, force] = useState(0)
  const [selected, setSelected] = useState({ r: 0, c: 0 })
  const [editing, setEditing] = useState<string | null>(null)

  useEffect(() => {
    const bump = () => force((v) => v + 1)
    shape.observe(bump)
    cells.observe(bump)
    return () => {
      shape.unobserve(bump)
      cells.unobserve(bump)
    }
  }, [shape, cells])

  const rows = Math.max(1, shape.get('rows') ?? 14)
  const cols = Math.max(1, shape.get('cols') ?? 7)

  const rawOf = useCallback(
    (r: number, c: number) => cells.get(`${r}:${c}`) ?? '',
    [cells],
  )

  const evaluator = useMemo(() => createEvaluator(rawOf), [rawOf, version])

  const setCell = (r: number, c: number, value: string) => {
    if (value === '') cells.delete(`${r}:${c}`)
    else cells.set(`${r}:${c}`, value)
  }

  const focusCell = (r: number, c: number) => {
    const el = document.querySelector<HTMLInputElement>(`[data-cell="${r}:${c}"]`)
    el?.focus()
    el?.select()
  }

  const move = (dr: number, dc: number) => {
    const next = {
      r: clamp(selected.r + dr, 0, rows - 1),
      c: clamp(selected.c + dc, 0, cols - 1),
    }
    setSelected(next)
    focusCell(next.r, next.c)
  }

  const addRow = () => shape.set('rows', rows + 1)
  const addCol = () => shape.set('cols', cols + 1)

  const removeRow = () => {
    if (rows <= 1) return
    doc.transact(() => {
      for (let c = 0; c < cols; c += 1) cells.delete(`${rows - 1}:${c}`)
      shape.set('rows', rows - 1)
    })
  }

  const removeCol = () => {
    if (cols <= 1) return
    doc.transact(() => {
      for (let r = 0; r < rows; r += 1) cells.delete(`${r}:${cols - 1}`)
      shape.set('cols', cols - 1)
    })
  }

  const formulaValue = rawOf(selected.r, selected.c)

  return (
    <div className="sh-editor">
      <div className="sh-toolbar">
        <span className="sh-ref">{colName(selected.c)}{selected.r + 1}</span>
        <div className="sh-fx">
          <span className="sh-fx-icon">fx</span>
          <input
            className="sh-fx-input"
            value={formulaValue}
            placeholder="输入内容，或以 = 开头写公式，如 =SUM(A2:A5)"
            onChange={(e) => setCell(selected.r, selected.c, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                focusCell(Math.min(selected.r + 1, rows - 1), selected.c)
              }
            }}
          />
        </div>
        <div className="sh-actions">
          <button type="button" className="sh-btn" onClick={addRow}>
            + 行
          </button>
          <button type="button" className="sh-btn" onClick={addCol}>
            + 列
          </button>
          <button type="button" className="sh-btn" onClick={removeRow} disabled={rows <= 1}>
            − 行
          </button>
          <button type="button" className="sh-btn" onClick={removeCol} disabled={cols <= 1}>
            − 列
          </button>
        </div>
      </div>

      <div className="sh-grid-wrap">
        <table className="sh-grid">
          <thead>
            <tr>
              <th className="sh-corner" />
              {Array.from({ length: cols }, (_v, c) => (
                <th
                  key={c}
                  className={`sh-col-head${c === selected.c ? ' is-active' : ''}`}
                >
                  {colName(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_v, r) => (
              <tr key={r}>
                <th className={`sh-row-head${r === selected.r ? ' is-active' : ''}`}>
                  {r + 1}
                </th>
                {Array.from({ length: cols }, (_c, c) => {
                  const key = `${r}:${c}`
                  const isEditing = editing === key
                  const isSelected = selected.r === r && selected.c === c
                  return (
                    <td key={c} className={isSelected ? 'is-selected' : ''}>
                      <input
                        data-cell={key}
                        className="sh-cell"
                        value={isEditing ? rawOf(r, c) : evaluator.display(r, c)}
                        spellCheck={false}
                        onFocus={() => {
                          setSelected({ r, c })
                          setEditing(key)
                        }}
                        onBlur={() => setEditing((cur) => (cur === key ? null : cur))}
                        onChange={(e) => setCell(r, c, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowDown' || e.key === 'Enter') {
                            e.preventDefault()
                            move(1, 0)
                          } else if (e.key === 'ArrowUp') {
                            e.preventDefault()
                            move(-1, 0)
                          } else if (e.key === 'Tab') {
                            e.preventDefault()
                            move(0, e.shiftKey ? -1 : 1)
                          } else if (e.key === 'ArrowRight' && e.currentTarget.selectionStart === e.currentTarget.value.length) {
                            e.preventDefault()
                            move(0, 1)
                          } else if (e.key === 'ArrowLeft' && e.currentTarget.selectionStart === 0) {
                            e.preventDefault()
                            move(0, -1)
                          }
                        }}
                      />
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="sh-foot">
        {rows} 行 × {cols} 列 · 支持 =SUM(A1:B3)、=AVG(…)、=MIN(…)、=MAX(…) 与四则运算
      </div>
    </div>
  )
}
