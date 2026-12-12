import net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { allocatePort, isPortFree, PORT_RANGE, releasePort } from '../../electron/ports'

const listeners: net.Server[] = []
const occupy = (port: number, host?: string) => new Promise<void>((resolve, reject) => {
  const s = net.createServer(); s.once('error', reject); s.listen(port, host, () => { listeners.push(s); resolve() })
})
const allocated: number[] = []
afterEach(async () => {
  await Promise.all(listeners.splice(0).map((s) => new Promise((r) => s.close(r))))
  allocated.splice(0).forEach(releasePort)
})
const alloc = async (taken: number[] = [], range?: [number, number]) => { const p = await allocatePort(taken, range); allocated.push(p); return p }

describe('allocatePort', () => {
  // A small private range keeps these tests away from ports other software on the machine might be using. It is below
  // the ports systems give to outgoing connections (32768 up on Linux, 49152 up elsewhere), or one of the other tests'
  // connections can be holding a port here just when we want to listen on it.
  const R: [number, number] = [27300, 27320]

  it('gives the lowest free port in the range', async () => {
    expect(await alloc([], R)).toBe(R[0])
  })
  it('skips ports that tasks already have, including archived ones', async () => {
    expect(await alloc([R[0], R[0] + 1], R)).toBe(R[0] + 2)
  })
  it('skips a port something on this machine is really using, whichever address it listens on', async () => {
    await occupy(R[0], '127.0.0.1')   // where Vite listens
    await occupy(R[0] + 1, '::1')     // where `localhost` can resolve
    await occupy(R[0] + 2)            // every interface
    await occupy(R[0] + 3, '0.0.0.0') // every IPv4 interface
    expect(await alloc([], R)).toBe(R[0] + 4)
  })
  it('never gives the same port twice, even for simultaneous requests that have not saved yet', async () => {
    const ports = await Promise.all(Array.from({ length: 8 }, () => alloc([], R)))
    expect(new Set(ports).size).toBe(8)
    // Something else on the machine may hold a port in the range, so do not demand a contiguous run
    for (const p of ports) expect(p).toBeGreaterThanOrEqual(R[0])
    for (const p of ports) expect(p).toBeLessThanOrEqual(R[1])
  })
  it('stays collision-free across successive calls even if the caller forgets to pass earlier ports', async () => {
    const a = await alloc([], R), b = await alloc([], R)
    expect(b).not.toBe(a)
  })
  it('reuses a port once it is released', async () => {
    const a = await alloc([], R); releasePort(a)
    expect(await alloc([], R)).toBe(a)
  })
  it('fails clearly when the range is used up', async () => {
    await expect(allocatePort([R[0], R[0] + 1], [R[0], R[0] + 1])).rejects.toThrow(/No free dev-server port left/)
  })
  it('recovers after a failed allocation (the queue does not jam)', async () => {
    await expect(allocatePort([1, 2], [1, 2])).rejects.toThrow()
    expect(await alloc([], R)).toBe(R[0])
  })
  it('keeps to a range away from the common defaults', () => {
    for (const common of [3000, 4200, 5173, 8000, 8080, 8081]) expect(common < PORT_RANGE[0] || common > PORT_RANGE[1]).toBe(true)
  })
})

describe('isPortFree', () => {
  it('says yes for an unused port and no for a used one', async () => {
    expect(await isPortFree(27330)).toBe(true)
    await occupy(27330)
    expect(await isPortFree(27330)).toBe(false)
  })
  it('only ever listens on loopback, so Windows never asks to let the app through its firewall', async () => {
    const listen = vi.spyOn(net.Server.prototype, 'listen')
    try {
      await isPortFree(27331)
      const hosts = listen.mock.calls.map((args) => args[1])
      expect(hosts.length).toBeGreaterThan(0)
      for (const host of hosts) expect(['127.0.0.1', '::1']).toContain(host)
    } finally {
      listen.mockRestore()
    }
  })
})
