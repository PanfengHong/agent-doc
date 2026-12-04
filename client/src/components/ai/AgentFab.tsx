interface Props {
  onOpen: () => void
}

/** 文档右下角的 AI 入口；面板打开时整体让位给面板 header 里的收起按钮 */
export function AgentFab({ onOpen }: Props) {
  return (
    <button
      type="button"
      className="agent-fab"
      data-role="ai-fab"
      title="AI 助手"
      aria-label="打开 AI 助手"
      onClick={onOpen}
    >
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <path
          d="M10 3.2l1.5 3.9 3.9 1.5-3.9 1.5L10 14l-1.5-3.9L4.6 8.6l3.9-1.5z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        <path d="M15.4 13.2l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7z" fill="currentColor" />
      </svg>
    </button>
  )
}
