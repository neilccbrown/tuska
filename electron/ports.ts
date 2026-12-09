import net from 'node:net'

/**
 * Dev-server ports for tasks. Each web-app task gets its own port, unique across every project and task, so several
 * tasks can run dev servers at once. They come from a range chosen to avoid the usual defaults (5173, 3000, 8080...).
 */
export const PORT_RANGE: readonly [number, number] = [5400, 5999]

/** Ports handed out by this process but possibly not yet saved by the caller, so concurrent allocations cannot collide. */
const reserved = new Set<number>()
let chain: Promise<unknown> = Promise.resolve()

const LOOPBACK = ['127.0.0.1', '::1']

/** Can we bind `port` on this one address? An address this machine does not have counts as "free". */
function bindable(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', (e: NodeJS.ErrnoException) => resolve(e.code !== 'EADDRINUSE' && e.code !== 'EACCES'))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen(port, host)
  })
}

/** True if something accepts connections on `port` (tried on both loopback addresses: Vite may use either). */
export function isListening(port: number): Promise<boolean> {
  const tryHost = (host: string) => new Promise<boolean>((resolve) => {
    const s = net.connect({ port, host })
    s.setTimeout(500, () => { s.destroy(); resolve(false) })
    s.once('connect', () => { s.destroy(); resolve(true) })
    s.once('error', () => resolve(false))
  })
  return Promise.all(LOOPBACK.map(tryHost)).then((r) => r.some(Boolean))
}

/**
 * True if nothing is listening on `port`. Binding each loopback address finds a program holding it there (where Vite
 * listens, and ::1 where `localhost` may resolve), and also a port the OS will not give out (Windows reserves ranges).
 * A program on the wildcard address (0.0.0.0 or ::) is found by connecting instead: binding the loopback address does
 * not notice it on Windows or macOS, and binding the wildcard address ourselves would make Windows ask the user to let
 * Tuska through the firewall, since only loopback is exempt.
 */
export async function isPortFree(port: number): Promise<boolean> {
  for (const host of LOOPBACK) if (!(await bindable(port, host))) return false
  return !(await isListening(port))
}

/**
 * Picks the lowest port in the range that no task has and nothing on this machine is using, and reserves it.
 * `taken` is every port already assigned to a task (including archived ones, which may be restored).
 */
export function allocatePort(taken: Iterable<number> = [], range: readonly [number, number] = PORT_RANGE): Promise<number> {
  const used = new Set(taken)
  const run = chain.catch(() => {}).then(async () => {
    for (let port = range[0]; port <= range[1]; port++) {
      if (used.has(port) || reserved.has(port)) continue
      if (!(await isPortFree(port))) continue
      reserved.add(port)
      return port
    }
    throw new Error(`No free dev-server port left in ${range[0]}-${range[1]}`)
  })
  chain = run
  return run
}

/** Forgets a reservation (used by tests). */
export function releasePort(port: number) {
  reserved.delete(port)
}
