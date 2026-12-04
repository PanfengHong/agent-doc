import * as Y from 'yjs'

/**
 * 文档类型。
 *
 * 类型不放在 URL 里，而是写进文档自身的 meta —— 它属于文档的属性，
 * 不属于「这次打开的方式」。这样分享链接、刷新、多人打开都不会串类型，
 * 也随 Y.Doc 快照一起持久化。
 */
export type DocType = 'doc' | 'markdown' | 'mindmap' | 'sheet' | 'stage'

export interface DocTypeInfo {
  type: DocType
  label: string
  desc: string
  /** 新建文档 id 的前缀，一眼能看出类型，也方便排查 */
  prefix: string
  color: string
}

export const DOC_TYPES: DocTypeInfo[] = [
  {
    type: 'doc',
    label: '文档',
    desc: '富文本，块级排版与格式',
    prefix: 'doc',
    color: '#3370ff',
  },
  {
    type: 'markdown',
    label: 'Markdown',
    desc: '源码与预览并排，适合写技术稿',
    prefix: 'md',
    color: '#0fc6c2',
  },
  {
    type: 'mindmap',
    label: '脑图',
    desc: '节点树，Tab 加子节点',
    prefix: 'mm',
    color: '#ff8800',
  },
  {
    type: 'sheet',
    label: '表格',
    desc: '单元格与 SUM 公式',
    prefix: 'sh',
    color: '#00b42a',
  },
  {
    type: 'stage',
    label: '阶段图',
    desc: '水平主线，每个阶段挂多条分支',
    prefix: 'st',
    color: '#7b61ff',
  },
]

const FALLBACK: DocTypeInfo = DOC_TYPES[0]

export function parseDocType(value: unknown): DocType {
  // 'timeline' 是阶段图早期的存储键，老文档还带着它，读的时候直接当阶段图
  if (value === 'timeline') return 'stage'
  if (
    value === 'markdown' ||
    value === 'mindmap' ||
    value === 'sheet' ||
    value === 'stage'
  ) {
    return value
  }
  return 'doc'
}

export function docTypeInfo(type: DocType): DocTypeInfo {
  return DOC_TYPES.find((t) => t.type === type) ?? FALLBACK
}

export function newDocId(type: DocType): string {
  // 6 位 base36 随机串：碰撞概率足够低，且不像 UUID 那样占宽度
  const rand = Math.random().toString(36).slice(2, 8).padEnd(6, '0')
  return `${docTypeInfo(type).prefix}-${rand}`
}

/* ------------------------------------------------------------------ *
 * 新建文档时的初始内容
 * ------------------------------------------------------------------ */

export const MARKDOWN_SAMPLE = `## 写点什么

支持 **加粗**、*斜体*、~~删除线~~、\`行内代码\`，以及 [链接](https://example.com)。

- 无序列表
- 第二项
  - 嵌套一层

1. 有序列表
2. 第二项

> 引用块：说一句重要的话。

\`\`\`ts
// 代码块带语法背景
const hello = (name: string) => \`你好，\${name}\`
\`\`\`

| 列 A | 列 B |
| --- | --- |
| 单元格 | 单元格 |

---

左边写源码，右边实时预览；两个人同时改，光标位置不会互相顶飞。
`

const MINDMAP_SEED: Array<{ id: string; text: string; parent: string | null }> = [
  { id: 'root', text: '中心主题', parent: null },
  { id: 'n1', text: '分支一', parent: 'root' },
  { id: 'n2', text: '分支二', parent: 'root' },
  { id: 'n3', text: '分支三', parent: 'root' },
  { id: 'n1a', text: '细节', parent: 'n1' },
]

const STAGE_SEED: Array<{ id: string; text: string; parent: string | null }> = [
  { id: 'root', text: '', parent: null },
  { id: 't1', text: '基础', parent: 'root' },
  { id: 't1a', text: '核心概念', parent: 't1' },
  { id: 't1b', text: '关键术语', parent: 't1' },
  { id: 't2', text: '进阶', parent: 'root' },
  { id: 't2a', text: '实践步骤', parent: 't2' },
  { id: 't2b', text: '常见误区', parent: 't2' },
  { id: 't3', text: '实战', parent: 'root' },
  { id: 't3a', text: '综合案例', parent: 't3' },
]

/**
 * 把类型与初始骨架写进 Y.Doc。
 *
 * 用调用方传进来的 origin 事务，是为了让元信息层能认出「这不是用户编辑」，
 * 否则新建文档一落地就带上「修改于」时间戳（刚创建就显示修改过）。
 */
export function seedDoc(doc: Y.Doc, type: DocType, origin?: unknown) {
  const meta = doc.getMap<string | number>('meta')
  if (meta.has('docType')) return

  doc.transact(() => {
    meta.set('docType', type)

    if (type === 'markdown') {
      const text = doc.getText('markdown')
      if (text.length === 0) text.insert(0, MARKDOWN_SAMPLE)
    }

    if (type === 'mindmap') {
      const nodes = doc.getMap<MindNode>('mindmap')
      if (nodes.size === 0) {
        MINDMAP_SEED.forEach((n, i) => {
          nodes.set(n.id, { ...n, order: i })
        })
      }
    }

    if (type === 'stage') {
      const nodes = doc.getMap<StageNode>('stage')
      if (nodes.size === 0) {
        STAGE_SEED.forEach((n, i) => {
          nodes.set(n.id, { ...n, order: i })
        })
      }
    }

    if (type === 'sheet') {
      const shape = doc.getMap<number>('sheet-shape')
      if (!shape.has('rows')) {
        shape.set('rows', 14)
        shape.set('cols', 7)
      }
      const cells = doc.getMap<string>('sheet-cells')
      if (cells.size === 0) {
        const head = [
          ['项目', '负责人', '状态', '工时', '备注'],
        ]
        head[0].forEach((text, c) => cells.set(`0:${c}`, text))
      }
    }
  }, origin)
}

/** 脑图节点：parent 为 null 的是根。order 决定同级顺序 */
export interface MindNode {
  text: string
  parent: string | null
  order: number
}

/** 阶段图节点：parent 为 null 的 root 隐藏，挂在 root 下的是主节点，其余是分支 */
export interface StageNode {
  text: string
  parent: string | null
  order: number
}
