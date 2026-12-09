import { spawn, type ChildProcess } from 'node:child_process'
import net from 'node:net'
import { SAFE_ID, validateCheckout } from './agent'
import { pathWith, resolveBinary } from './bin'
import { buildEnv } from './env'
import { devServerEnv, guardAgainstOrphans, killTree } from './setup'

/**
 * Runs a project's dev server for a task, on the task's own port. The command is the one the user confirmed for the
 * project (for example `npm run serve:python`); it runs in the task's checkout with PORT/TUSKA_PORT set and the port
 * guard loaded, so even a script that hard-codes `--port 8081` ends up on the task's port.
 *
 * Progress is reported through `emit` as `{ type: 'dev_server', status, code?, log }`:
 *   running - something is accepting connections on the port
 *   stopped - the server ended (asked to, or exited cleanly)
 *   failed  - the server ended with an error; `log` holds the end of its output
 */
export interface DevServerEvent {
  type: 'dev_server' | 'run_command'
  status: 'running' | 'stopped' | 'failed'
  code?: number | null
  log: string[]
}
export type DevServerEmit = (taskId: string, event: DevServerEvent) => void
export interface DevServerStart { cwd: string; port: number; command: string }
/** A run command needs no port: it is run, ends, and is run again. */
export interface RunStart { cwd: string; command: string }

/**
 * Two kinds of long-lived command share this runner:
 *   dev  a dev server: given the task's port, and reported `running` once something answers on it.
 *   run  a run command (`./gradlew run`): no port, `running` from the moment it starts, its output streamed as it
 *        arrives, and it normally ends by itself (`stopped` on exit 0, `failed` otherwise).
 */
export type RunKind = 'dev' | 'run'

const LOG_LINES = 40
const RUN_LOG_LINES = 300
const RUN_LOG_EVERY_MS = 250
const PROBE_EVERY_MS = 300
const PROBE_FOR_MS = 5 * 60_000

/** Checks an untrusted start request: the command may only run inside a checkout we created, on a plausible port. */
export function validateDevStart(checkoutsRoot: string, req: Record<string, unknown>): { taskId: string } & DevServerStart {
  const taskId = String(req.taskId)
  if (!SAFE_ID.test(taskId)) throw new Error('Invalid task id')
  const cwd = validateCheckout(checkoutsRoot, req.cwd)
  const port = req.port as number
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid dev port')
  return { taskId, cwd, port, command: validateDevCommand(req.command) }
}

/** Checks an untrusted run request: the command may only run inside a checkout we created. */
export function validateRunStart(checkoutsRoot: string, req: Record<string, unknown>): { taskId: string } & RunStart {
  const taskId = String(req.taskId)
  if (!SAFE_ID.test(taskId)) throw new Error('Invalid task id')
  return { taskId, cwd: validateCheckout(checkoutsRoot, req.cwd), command: validateDevCommand(req.command) }
}

/** A single line of text: it is handed to the shell, so a newline would mean several commands. */
export function validateDevCommand(command: unknown): string {
  if (typeof command !== 'string') throw new Error('Invalid dev-server command')
  const c = command.trim()
  if (!c || c.length > 500 || /[\r\n\0]/.test(c)) throw new Error('Invalid dev-server command')
  return c
}

/** True if something accepts connections on `port` (tried on both loopback addresses: Vite may use either). */
export function isListening(port: number): Promise<boolean> {
  const tryHost = (host: string) => new Promise<boolean>((resolve) => {
    const s = net.connect({ port, host })
    s.setTimeout(500, () => { s.destroy(); resolve(false) })
    s.once('connect', () => { s.destroy(); resolve(true) })
    s.once('error', () => resolve(false))
  })
  return Promise.all([tryHost('127.0.0.1'), tryHost('::1')]).then((r) => r.some(Boolean))
}

interface Running { child: ChildProcess; log: string[]; stopping: boolean; probe?: ReturnType<typeof setInterval>; flush?: ReturnType<typeof setTimeout> }

export class DevServerRunner {
  private running = new Map<string, Running>()
  constructor(private emit: DevServerEmit, private opts: { portGuardPath?: string; kind?: RunKind } = {}) {}

  private get isRun() { return this.opts.kind === 'run' }
  private get type(): DevServerEvent['type'] { return this.isRun ? 'run_command' : 'dev_server' }

  runningIds(): string[] { return [...this.running.keys()] }

  /** Starts the task's dev server. Does nothing if it is already running (so a page reload cannot start a second one). */
  start(taskId: string, req: RunStart & { port?: number }): void {
    if (this.running.has(taskId)) return
    const isRun = this.isRun
    const maxLines = isRun ? RUN_LOG_LINES : LOG_LINES
    const npm = resolveBinary('npm')
    const child = spawn(req.command, {
      cwd: req.cwd,
      shell: true, // the command is the user's own, typed or confirmed by them, like a line in their terminal
      env: { ...buildEnv('base'), ...(npm ? { PATH: pathWith(npm) } : {}), ...(isRun || req.port === undefined ? {} : devServerEnv(req.port, this.opts.portGuardPath)), FORCE_COLOR: '0', NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32', // own process group, so stopping it also stops what npm started
    })
    guardAgainstOrphans(child)
    const run: Running = { child, log: [], stopping: false }
    this.running.set(taskId, run)

    const pending = { out: '', err: '' }
    const feed = (key: 'out' | 'err') => (c: Buffer) => {
      const parts = (pending[key] + c.toString('utf8')).split(/\r?\n|\r/)
      pending[key] = parts.pop() ?? ''
      for (const l of parts) if (l.trim()) { run.log.push(l.trimEnd()); if (run.log.length > maxLines) run.log.shift() }
      if (isRun && parts.length && !run.flush) {
        // Stream the output of a run command, but not once per line: at most every RUN_LOG_EVERY_MS.
        run.flush = setTimeout(() => {
          run.flush = undefined
          if (this.running.get(taskId) === run) this.emit(taskId, { type: this.type, status: 'running', log: run.log.slice(-maxLines) })
        }, RUN_LOG_EVERY_MS)
      }
    }
    child.stdout!.on('data', feed('out'))
    child.stderr!.on('data', feed('err'))

    let announced = false
    let probing = false
    const started = Date.now()
    if (isRun) this.emit(taskId, { type: this.type, status: 'running', log: [] })
    else run.probe = setInterval(() => {
      if (probing) return
      probing = true
      void isListening(req.port!).then((up) => {
        probing = false
        if (up && !announced && this.running.get(taskId) === run) {
          announced = true
          clearInterval(run.probe)
          this.emit(taskId, { type: this.type, status: 'running', log: [...run.log] })
        } else if (Date.now() - started > PROBE_FOR_MS) clearInterval(run.probe)
      })
    }, PROBE_EVERY_MS)

    let ended = false
    const end = (code: number | null, error?: string) => {
      if (ended) return
      ended = true
      clearInterval(run.probe)
      clearTimeout(run.flush)
      for (const k of ['out', 'err'] as const) if (pending[k].trim()) run.log.push(pending[k].trimEnd())
      if (error) run.log.push(error)
      if (this.running.get(taskId) === run) this.running.delete(taskId)
      this.emit(taskId, { type: this.type, status: run.stopping || code === 0 ? 'stopped' : 'failed', code, log: run.log.slice(-maxLines) })
    }
    child.on('error', (e) => end(-1, e.message))
    child.on('close', (code) => end(code))
  }

  /** Stops the task's dev server (and anything it started). */
  stop(taskId: string): void {
    const run = this.running.get(taskId)
    if (!run) return
    run.stopping = true
    killTree(run.child)
  }

  killAll(): void {
    for (const id of [...this.running.keys()]) this.stop(id)
  }
}
