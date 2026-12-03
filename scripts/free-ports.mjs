// Finds currently free TCP ports on 127.0.0.1. Run as a script it prints them as JSON: `node scripts/free-ports.mjs 2`.
import net from 'node:net'
import { pathToFileURL } from 'node:url'

const one = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })

/** `n` distinct free ports. (Held open together so the OS cannot hand out the same one twice.) */
export async function freePorts(n) {
  const servers = []
  const ports = []
  try {
    for (let i = 0; i < n; i++) {
      const s = net.createServer()
      await new Promise((resolve, reject) => { s.once('error', reject); s.listen(0, '127.0.0.1', resolve) })
      servers.push(s)
      ports.push(s.address().port)
    }
  } finally {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))))
  }
  return ports
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log(JSON.stringify(await freePorts(Number(process.argv[2] ?? 1))))
}
export { one as freePort }
