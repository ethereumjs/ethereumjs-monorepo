import * as net from 'node:net'

/** Lightweight TCP connect probe (connect + immediate destroy). */
export function probeTcpReachability(
  address: string,
  tcpPort: number,
  timeoutMs = 2000,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket()
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    timer.unref?.()
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.connect(tcpPort, address)
  })
}
