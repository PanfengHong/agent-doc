import { useEffect, useState } from 'react'
import type { WebsocketProvider } from 'y-websocket'
import { nameInitial } from '../avatar'
import type { Identity } from '../collab'

interface Props {
  provider: WebsocketProvider
}

interface Presence extends Identity {
  clientId: number
}

export function Collaborators({ provider }: Props) {
  const [users, setUsers] = useState<Presence[]>([])

  useEffect(() => {
    const awareness = provider.awareness
    const sync = () => {
      const next: Presence[] = []
      awareness.getStates().forEach((state, clientId) => {
        const user = (state as { user?: Identity }).user
        if (user?.name) next.push({ clientId, name: user.name, color: user.color })
      })
      setUsers(next.sort((a, b) => a.clientId - b.clientId))
    }
    awareness.on('change', sync)
    awareness.on('update', sync)
    sync()
    return () => {
      awareness.off('change', sync)
      awareness.off('update', sync)
    }
  }, [provider])

  const localId = provider.awareness.clientID
  const shown = users.slice(0, 5)
  const rest = users.length - shown.length

  return (
    <div className="avatars">
      {shown.map((user) => (
        <span
          key={user.clientId}
          className={`avatar${user.clientId === localId ? ' is-local' : ''}`}
          style={{ background: user.color }}
          title={user.clientId === localId ? `${user.name}（你）` : user.name}
        >
          {nameInitial(user.name)}
        </span>
      ))}
      {rest > 0 && <span className="avatar avatar-more">+{rest}</span>}
      {users.length === 0 && <span className="avatar-placeholder">暂无协作者</span>}
    </div>
  )
}
