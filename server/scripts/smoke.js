/**
 * 协同协议冒烟测试：两个裸客户端直连服务端，验证
 *   A 的修改能同步到 B，B 的修改能回流到 A。
 *
 * 用法：先启动服务端（npm run dev），再执行 npm run smoke
 */
import { WebSocket } from 'ws'
import * as Y from 'yjs'
import * as syncProtocol from 'y-protocols/sync'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'

const MSG_SYNC = 0
const SERVER = process.env.WS_URL ?? 'ws://localhost:1234'
const ROOM = `smoke-${Date.now().toString(36)}`
const REMOTE = 'remote'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function connect(room) {
  const doc = new Y.Doc()
  const ws = new WebSocket(`${SERVER}/${room}`)

  const send = (encoder) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(encoding.toUint8Array(encoder))
  }

  ws.on('message', (data) => {
    const decoder = decoding.createDecoder(new Uint8Array(data))
    if (decoding.readVarUint(decoder) !== MSG_SYNC) return

    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MSG_SYNC)
    syncProtocol.readSyncMessage(decoder, encoder, doc, REMOTE)
    if (encoding.length(encoder) > 1) send(encoder)
  })

  // 本地改动上行，远端改动不打回去，避免回环
  doc.on('update', (update, origin) => {
    if (origin === REMOTE) return
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MSG_SYNC)
    syncProtocol.writeUpdate(encoder, update)
    send(encoder)
  })

  ws.on('open', () => {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MSG_SYNC)
    syncProtocol.writeSyncStep1(encoder, doc)
    send(encoder)
  })

  return { doc, ws, text: doc.getText('body') }
}

function assert(cond, message) {
  if (!cond) {
    console.error(`  FAIL  ${message}`)
    process.exitCode = 1
    throw new Error(message)
  }
  console.log(`  ok    ${message}`)
}

async function main() {
  console.log(`room: ${ROOM}`)

  const a = connect(ROOM)
  await sleep(300)
  const b = connect(ROOM)
  await sleep(300)

  a.text.insert(0, '来自 A 的文字')
  await sleep(400)
  assert(b.text.toString() === '来自 A 的文字', 'A 的写入到达了 B')

  b.text.insert(b.text.length, '，以及 B 的补充')
  await sleep(400)
  assert(
    a.text.toString() === '来自 A 的文字，以及 B 的补充',
    'B 的写入回流到 A',
  )

  // 并发插入：两端同时改，验证收敛
  a.text.insert(0, '[A]')
  b.text.insert(0, '[B]')
  await sleep(500)
  assert(
    a.text.toString() === b.text.toString(),
    '并发插入后两端文档一致（CRDT 收敛）',
  )
  console.log(`  收敛结果: ${a.text.toString()}`)

  a.ws.close()
  b.ws.close()
  await sleep(200)
  console.log('\nPASS')
  process.exit(0)
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
