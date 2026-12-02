'use strict'
/**
 * Moves dev servers onto the task's own port WITHOUT touching the project's files.
 *
 * Projects often hard-code a port in package.json scripts (`vite --port 8081`), where an environment variable or an
 * extra flag would not override it. So this file is loaded into every Node process the agent starts (the app sets
 * NODE_OPTIONS=--require <this file>) and, when the process is a known dev server and FUTURE_IDE_PORT is set, rewrites
 * the port in that process's command line before the tool reads it. Nothing is written to disk.
 *
 * It must never break anything: it does nothing unless FUTURE_IDE_PORT is a valid port and the script is one of the
 * dev servers below, and any error is swallowed.
 */

/** Per-tool rules. `serves(positionals)` says whether this invocation starts a server (not, say, `vite build`). */
const RULES = [
  {
    name: 'vite',
    script: /(^|[\\/])vite([\\/]bin[\\/]vite(\.js)?)?$/,
    // `vite`, `vite dev`, `vite serve`, `vite preview`, `vite <root>` serve; build/optimize do not.
    serves: (pos) => !['build', 'optimize'].includes(pos[0]),
    longFlags: ['--port'],
    shortFlags: [],
    add: (port) => ['--port', String(port)],
    extra: ['--strictPort'], // fail loudly instead of quietly wandering onto another task's port
  },
  {
    name: 'next',
    script: /(^|[\\/])next([\\/]dist[\\/]bin[\\/]next)?$/,
    serves: (pos) => ['dev', 'start'].includes(pos[0]),
    longFlags: ['--port'],
    shortFlags: ['-p'],
    add: (port) => ['--port', String(port)],
  },
  {
    name: 'nuxt',
    script: /(^|[\\/])(nuxi|nuxt)([\\/](bin[\\/])?(nuxi|nuxt)\.m?js)?$/,
    serves: (pos) => ['dev', 'preview'].includes(pos[0]),
    longFlags: ['--port'],
    shortFlags: ['-p'],
    add: (port) => ['--port', String(port)],
  },
  {
    name: 'vue-cli-service',
    script: /vue-cli-service(\.js)?$/,
    serves: (pos) => pos[0] === 'serve',
    longFlags: ['--port'],
    shortFlags: [],
    add: (port) => ['--port', String(port)],
  },
  {
    name: 'ng',
    script: /(^|[\\/])ng([\\/]bin[\\/]ng(\.js)?)?$/,
    serves: (pos) => ['serve', 's'].includes(pos[0]),
    longFlags: ['--port'],
    shortFlags: [],
    add: (port) => ['--port', String(port)],
  },
  {
    name: 'webpack',
    script: /(webpack-cli[\\/]bin[\\/]cli|webpack-dev-server[\\/]bin[\\/]webpack-dev-server)(\.js)?$/,
    serves: (pos, script) => /webpack-dev-server/.test(script) || ['serve', 's', 'server'].includes(pos[0]),
    longFlags: ['--port'],
    shortFlags: [],
    add: (port) => ['--port', String(port)],
  },
  {
    name: 'astro',
    script: /(^|[\\/])astro([\\/]astro(\.js)?)?$/,
    serves: (pos) => ['dev', 'preview'].includes(pos[0]),
    longFlags: ['--port'],
    shortFlags: [],
    add: (port) => ['--port', String(port)],
  },
  {
    name: 'parcel',
    script: /(^|[\\/])parcel([\\/]lib[\\/]bin(\.js)?)?$/,
    serves: (pos) => pos[0] !== 'build' && pos[0] !== 'watch',
    longFlags: ['--port'],
    shortFlags: ['-p'],
    add: (port) => ['--port', String(port)],
  },
  {
    // `serve` (the static file server): -l/--listen/-p take a port (or an endpoint like tcp://0.0.0.0:8081).
    name: 'serve',
    script: /(^|[\\/])serve([\\/]build[\\/]main(\.js)?)?$/,
    serves: () => true,
    longFlags: ['--listen'],
    shortFlags: ['-l', '-p'],
    add: (port) => ['--listen', String(port)],
  },
]

/** Replaces the port inside a flag value such as 8081 or tcp://0.0.0.0:8081, leaving anything else as it was. */
function withPort(value, port) {
  if (/^\d+$/.test(value)) return String(port)
  const m = /^(.*:)(\d+)$/.exec(value)
  return m ? m[1] + port : value
}

/**
 * Pure: given a tool's rule and its arguments, returns the arguments with the port moved to `port`.
 * Existing port flags are rewritten (so `--port 8081` becomes `--port <port>`); if there is none, one is added.
 * Returns null if this invocation does not start a server.
 */
function rewriteArgs(rule, script, args, port) {
  const positionals = []
  for (const a of args) { if (a === '--') break; if (!a.startsWith('-')) positionals.push(a) }
  if (!rule.serves(positionals, script)) return null

  const out = []
  let rewritten = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const eq = a.indexOf('=')
    const name = eq > 0 ? a.slice(0, eq) : a
    const isPortFlag = rule.longFlags.includes(name) || rule.shortFlags.includes(name)
    if (isPortFlag && eq > 0) { out.push(`${name}=${withPort(a.slice(eq + 1), port)}`); rewritten = true }
    else if (isPortFlag && i + 1 < args.length) { out.push(a, withPort(args[++i], port)); rewritten = true }
    else out.push(a)
  }
  if (!rewritten) out.push(...rule.add(port))
  for (const extra of rule.extra || []) if (!out.includes(extra)) out.push(extra)
  return out
}

/** The port the process was originally asked to use, for the one-line notice. */
function originalPort(rule, args) {
  for (let i = 0; i < args.length; i++) {
    const eq = args[i].indexOf('=')
    const name = eq > 0 ? args[i].slice(0, eq) : args[i]
    if (rule.longFlags.includes(name) || rule.shortFlags.includes(name)) {
      const v = eq > 0 ? args[i].slice(eq + 1) : args[i + 1]
      const m = v && /(\d+)$/.exec(v)
      if (m) return m[1]
    }
  }
  return undefined
}

function apply() {
  const port = Number(process.env.FUTURE_IDE_PORT)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return
  const script = process.argv[1]
  if (!script) return
  const candidates = [script]
  try { candidates.push(require('fs').realpathSync(script)) } catch { /* not a file: fine */ }
  const args = process.argv.slice(2)
  for (const candidate of candidates) {
    const rule = RULES.find((r) => r.script.test(candidate))
    if (!rule) continue
    const next = rewriteArgs(rule, candidate, args, port)
    if (!next) return
    const was = originalPort(rule, args)
    process.argv = process.argv.slice(0, 2).concat(next)
    process.stderr.write(`[future-ide] ${rule.name} will listen on port ${port}${was && was !== String(port) ? ` (not ${was})` : ''}, this task's own port\n`)
    return
  }
}

try { apply() } catch { /* never get in the way of the real program */ }

module.exports = { RULES, rewriteArgs, withPort }
