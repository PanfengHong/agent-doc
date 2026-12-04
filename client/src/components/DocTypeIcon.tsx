import type { DocType } from '../doctypes'

interface Props {
  type: DocType
  size?: number
}

/** 各文档类型的线性图标，侧栏与菜单共用 */
export function DocTypeIcon({ type, size = 14 }: Props) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    'aria-hidden': true as const,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.1,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  }

  if (type === 'markdown') {
    return (
      <svg {...common}>
        <rect x="1.6" y="3.2" width="12.8" height="9.6" rx="1.6" />
        <path d="M4.2 10.4V6.1l1.7 2 1.7-2v4.3" />
        <path d="M11 6.2v3.4M9.7 8.3 11 9.7l1.3-1.4" />
      </svg>
    )
  }

  if (type === 'mindmap') {
    return (
      <svg {...common}>
        <rect x="1.4" y="6.2" width="4" height="3.6" rx="1" />
        <rect x="10.6" y="1.6" width="4" height="3.2" rx="1" />
        <rect x="10.6" y="11.2" width="4" height="3.2" rx="1" />
        <path d="M5.4 8h2.2c.9 0 1-.6 1-1.3V4.6c0-.7.4-1.4 1.2-1.4h.8M5.4 8h2.2c.9 0 1 .6 1 1.3v1.9c0 .7.4 1.4 1.2 1.4h.8" />
      </svg>
    )
  }

  if (type === 'sheet') {
    return (
      <svg {...common}>
        <rect x="1.6" y="2.6" width="12.8" height="10.8" rx="1.6" />
        <path d="M1.6 6.2h12.8M1.6 9.8h12.8M6 2.6v10.8M10.2 2.6v10.8" />
      </svg>
    )
  }

  if (type === 'stage') {
    return (
      <svg {...common}>
        <path d="M1.6 4.6h12.8" />
        <rect x="5" y="2.4" width="6" height="4.4" rx="1.2" />
        <path d="M8 6.8v5.4" />
        <path d="M8 9.2h3.2M8 11.8h3.2" />
      </svg>
    )
  }

  return (
    <svg {...common}>
      <path d="M3.5 1.5h5.6L13 5.4v9.1a.9.9 0 0 1-.9.9H3.5a.9.9 0 0 1-.9-.9V2.4a.9.9 0 0 1 .9-.9z" />
      <path d="M9 1.7v3.9h3.8" />
    </svg>
  )
}
