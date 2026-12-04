/**
 * 轻量 Markdown 渲染器。
 *
 * 为什么不用 marked / markdown-it：预览只需要覆盖常用语法，
 * 而我们要在渲染里做一件事——**先转义再替换**，保证用户输入的
 * HTML 不会被执行（这套渲染直接 innerHTML 进 DOM）。
 * 现成库的 raw HTML 默认是放开的，为这个场景反而不便。
 *
 * 语法覆盖：标题、代码块、引用、有序/无序列表（含嵌套）、表格、
 * 分割线、段落；行内：加粗、斜体、删除线、行内代码、链接、图片。
 */

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}

function inline(src: string): string {
  let out = escapeHtml(src)

  // 行内代码先抽出来占位，否则里面的 * 和 _ 会被当成强调语法
  const codes: string[] = []
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => {
    codes.push(code)
    return `\u0000${codes.length - 1}\u0000`
  })

  out = out.replace(
    /!\[([^\]]*)\]\(([^)\s]+)\)/g,
    '<img alt="$1" src="$2" loading="lazy" />',
  )
  out = out.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>',
  )
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')

  out = out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => {
    return `<code>${codes[Number(i)]}</code>`
  })
  return out
}

interface ListItem {
  indent: number
  ordered: boolean
  text: string
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((s) => s.trim())
}

function buildList(items: ListItem[], start: number, indent: number): [string, number] {
  const tag = items[start].ordered ? 'ol' : 'ul'
  let html = `<${tag}>`
  let i = start

  while (i < items.length && items[i].indent >= indent) {
    if (items[i].indent > indent) break // 更深的层级交给上一层的 li 处理
    const it = items[i]
    i += 1

    let child = ''
    if (i < items.length && items[i].indent > indent) {
      const [sub, next] = buildList(items, i, items[i].indent)
      child = sub
      i = next
    }

    const task = /^\[( |x|X)\]\s+(.*)$/.exec(it.text)
    if (task) {
      const checked = task[1].toLowerCase() === 'x'
      html += `<li class="md-task"><input type="checkbox" disabled${
        checked ? ' checked' : ''
      } /> <span>${inline(task[2])}</span>${child}</li>`
    } else {
      html += `<li>${inline(it.text)}${child}</li>`
    }
  }

  return [`${html}</${tag}>`, i]
}

export function renderMarkdown(src: string): string {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (/^\s*$/.test(line)) {
      i += 1
      continue
    }

    // 代码块
    const fence = /^\s*```(\S*)\s*$/.exec(line)
    if (fence) {
      const lang = fence[1]
      const buf: string[] = []
      i += 1
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        buf.push(lines[i])
        i += 1
      }
      i += 1 // 跳过结束围栏
      out.push(
        `<pre data-lang="${escapeHtml(lang)}"><code>${escapeHtml(buf.join('\n'))}</code></pre>`,
      )
      continue
    }

    // 标题
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const level = heading[1].length
      const text = heading[2].replace(/\s+#+\s*$/, '')
      out.push(`<h${level}>${inline(text)}</h${level}>`)
      i += 1
      continue
    }

    // 分割线
    if (/^\s*(\*{3,}|-{3,}|_{3,})\s*$/.test(line)) {
      out.push('<hr />')
      i += 1
      continue
    }

    // 表格：当前行有 |，下一行是分隔行（|---|:--:|）
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:*-]*-[\s:|-]*\|?\s*$/.test(lines[i + 1]) &&
      lines[i + 1].includes('-')
    ) {
      const head = splitRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
        rows.push(splitRow(lines[i]))
        i += 1
      }
      const thead = head.map((c) => `<th>${inline(c)}</th>`).join('')
      const tbody = rows
        .map(
          (r) =>
            `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`,
        )
        .join('')
      out.push(
        `<div class="md-table-wrap"><table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`,
      )
      continue
    }

    // 引用：连续 > 行，内部递归渲染
    if (/^\s*>\s?/.test(line)) {
      const buf: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      out.push(`<blockquote>${renderMarkdown(buf.join('\n'))}</blockquote>`)
      continue
    }

    // 列表：收集连续的列表行（含缩进层级）
    if (/^(\s*)([-*+]|\d+\.)\s+/.test(line)) {
      const items: ListItem[] = []
      let baseIndent = 0
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(lines[i])
        if (!m) break
        const indent = m[1].replace(/\t/g, '  ').length
        if (items.length === 0) baseIndent = indent
        items.push({
          indent,
          ordered: /\d+\./.test(m[2]),
          text: m[3],
        })
        i += 1
      }
      const [html] = buildList(items, 0, baseIndent)
      out.push(html)
      continue
    }

    // 段落
    const buf: string[] = []
    while (i < lines.length) {
      const l = lines[i]
      if (
        /^\s*$/.test(l) ||
        /^\s*```/.test(l) ||
        /^#{1,6}\s+/.test(l) ||
        /^\s*>\s?/.test(l) ||
        /^(\s*)([-*+]|\d+\.)\s+/.test(l) ||
        /^\s*(\*{3,}|-{3,}|_{3,})\s*$/.test(l)
      ) {
        break
      }
      buf.push(l)
      i += 1
    }
    if (buf.length > 0) out.push(`<p>${inline(buf.join('\n'))}</p>`)
  }

  return out.join('\n')
}
