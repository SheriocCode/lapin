// Test client for a private Lapin editor. Wait for the requested operation, ignoring events.
export async function command<T=void>(url: string, method: string, params: Record<string, unknown>) {
  const socket = new WebSocket(url)
  socket.binaryType = 'arraybuffer'
  let timeout: NodeJS.Timeout | undefined
  try {
    return await new Promise<T>((done, fail) => {
      timeout = setTimeout(() => fail(new Error(method + ' timed out')), 30000)
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }))
      socket.onerror = socket.onclose = () => fail(new Error(method + ' disconnected'))
      socket.onmessage = ({data}) => {
        const bytes = Buffer.from(data)
        const reply = JSON.parse(bytes.toString('ascii', 0, 4) === 'LPF1'
          ? bytes.toString('utf8', 8, 8 + bytes.readUInt32LE(4)) : bytes.toString('utf8'))
        if (reply.event || reply.id !== 1) return
        if (reply.error) fail(new Error(reply.error))
        else done(reply.result)
      }
    })
  } finally {
    clearTimeout(timeout)
    socket.close()
  }
}
