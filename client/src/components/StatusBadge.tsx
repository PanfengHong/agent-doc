import { useEffect, useState } from 'react'
import type { WebsocketProvider } from 'y-websocket'

type State = 'connecting' | 'connected' | 'disconnected'

const LABEL: Record<State, string> = {
  connecting: '连接中',
  connected: '已同步',
  disconnected: '离线',
}

export function StatusBadge({ provider }: { provider: WebsocketProvider }) {
  const [status, setStatus] = useState<State>(
    (provider.wsconnected ? 'connected' : 'connecting') as State,
  )

  useEffect(() => {
    const onStatus = (event: { status: State }) => setStatus(event.status)
    const onSync = () => setStatus(provider.wsconnected ? 'connected' : 'disconnected')
    provider.on('status', onStatus)
    provider.on('sync', onSync)
    return () => {
      provider.off('status', onStatus)
      provider.off('sync', onSync)
    }
  }, [provider])

  return (
    <span className={`status status-${status}`}>
      <i className="status-dot" />
      {LABEL[status]}
    </span>
  )
}
