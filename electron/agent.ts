import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ApprovalBroker } from './approvals'
import { APPENDED_SYSTEM_PROMPT } from './prompts'

export type Emit = (taskId: string, event: unknown) => void

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

export function repoNameFromUrl(url: string): string {
  const last = url.replace(/\/+$/, '').split(/[/:]/).pop() ?? 'repo'
  return last.replace(/\.git$/, '').replace(/[^A-Za-z0-9._-]/g, '_') || 'repo'
}

/**
 * Clones gitUrl into <root>/<repo>/<taskId> and returns that path.
 * onProgress receives each progress line git prints (e.g. "Receiving objects:  45% (450/1000)").
 */
export function cloneRepo(
  root: string,
  taskId: string,
  gitUrl: string,
  onProgress: (line: string) => void = () => {},
): Promise<string> {
  if (!SAFE_ID.test(taskId)) return Promise.reject(new Error('Invalid task id'))
  if (!gitUrl || gitUrl.startsWith('-') || /\s/.test(gitUrl)) return Promise.reject(new Error('Invalid Git URL'))

  const dest = path.join(root, repoNameFromUrl(gitUrl), taskId)
  if (fs.existsSync(dest)) return Promise.reject(new Error(`Checkout already exists: ${dest}`))
  fs.mkdirSync(path.dirname(dest), { recursive: true })

  return new Promise((resolve, reject) => {
    // --progress forces progress output even though stderr isn't a terminal.
    const child = spawn(
      'git',
      ['-c', 'protocol.ext.allow=never', 'clone', '--progress', '--', gitUrl, dest],
      { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let pending = ''
    const tail: string[] = []
    const flush = (final: boolean) => {
      // git redraws progress with \r, so both \r and \n end a line.
      const parts = pending.split(/[\r\n]+/)
      pending = final ? '' : (parts.pop() ?? '')
      for (const part of parts) {
        const line = part.trim()
        if (line) { tail.push(line); if (tail.length > 6) tail.shift(); onProgress(line) }
      }
    }
    child.stderr.on('data', (c: Buffer) => { pending += c.toString('utf8'); flush(false) })
    child.on('error', (e) => {
      fs.rmSync(dest, { recursive: true, force: true })
      reject(new Error(e.message))
    })
    child.on('close', (code) => {
      flush(true)
      if (code === 0) resolve(dest)
      else {
        fs.rmSync(dest, { recursive: true, force: true })
        const fatal = tail.findIndex((l) => l.startsWith('fatal:') || l.startsWith('error:'))
        reject(new Error(fatal >= 0 ? tail.slice(fatal).join('\n') : `git clone failed (exit ${code})`))
      }
    })
  })
}

/** Finds an executable. A GUI-launched Electron app often lacks the shell's PATH, so also try common install dirs. */
export function resolveBinary(name: string): string | undefined {
  const dirs = [
    ...(process.env.PATH ?? '').split(path.delimiter),
    path.join(os.homedir(), '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  for (const d of dirs) {
    const p = path.join(d, name)
    if (d && fs.existsSync(p)) return p
  }
}

function resolveClaude(): string {
  return process.env.CLAUDE_BIN ?? resolveBinary('claude') ?? 'claude'
}

/**
 * How the agent decides whether it may run a tool without asking. Default `auto`: a classifier approves benign
 * actions on its own (so e.g. `gh issue view` just runs) and the user isn't asked. Override with
 * FUTURE_IDE_PERMISSION_MODE=acceptEdits to get the stricter behaviour where only edits and a short list of
 * read-only commands run unprompted and everything else goes to the approval card. `bypassPermissions` is
 * deliberately not selectable.
 */
const PERMISSION_MODES = ['auto', 'acceptEdits', 'manual', 'plan', 'dontAsk']
export function permissionMode(env: NodeJS.ProcessEnv = process.env): string {
  const m = env.FUTURE_IDE_PERMISSION_MODE
  return m && PERMISSION_MODES.includes(m) ? m : 'auto'
}

export interface SendRequest {
  cwd: string
  sessionId: string
  /** False for the first prompt of a session (creates it); true afterwards (continues it). */
  resume: boolean
  prompt: string
  /** Actions the user has already allowed for this task (see approvals.ts). */
  allowRules?: string[]
}

/** Resolves `cwd` and checks it is an existing directory inside our checkouts folder. */
export function validateCheckout(checkoutsRoot: string, cwd: unknown): string {
  const root = path.resolve(checkoutsRoot) + path.sep
  const resolved = path.resolve(String(cwd))
  if (!resolved.startsWith(root) || !fs.existsSync(resolved)) throw new Error('Checkout not found')
  return resolved
}

export interface RepoState {
  /** Modified, staged or untracked files. */
  uncommitted: number
  /** Commits on any local branch that exist on no remote. */
  unpushed: number
  stashes: number
}

const git = (cwd: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile('git', args, { cwd, timeout: 20000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout)),
  )

/**
 * A fingerprint of the checkout's remote-tracking branches. A push updates these (however it was done: `git push`,
 * `gh pr create`, a script...), while merely committing does not. null if it can't be read.
 */
export async function remoteRefsSnapshot(cwd: string): Promise<string | null> {
  try {
    return (await git(cwd, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes'])).split('\n').sort().join('\n')
  } catch {
    return null
  }
}

const lines = (s: string) => s.split('\n').filter((l) => l.trim()).length

/** Work that exists only in this checkout. "Unpushed" is judged against the remote refs as last fetched. */
export async function getRepoState(cwd: string): Promise<RepoState> {
  const [status, unpushed, stash] = await Promise.all([
    git(cwd, ['status', '--porcelain']),
    git(cwd, ['rev-list', '--count', '--branches', '--not', '--remotes']),
    git(cwd, ['stash', 'list']),
  ])
  return { uncommitted: lines(status), unpushed: Number(unpushed.trim()) || 0, stashes: lines(stash) }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Validates an untrusted send request: the agent may only run inside a checkout we created. */
export function validateSend(checkoutsRoot: string, req: Record<string, unknown>): { taskId: string; req: SendRequest } {
  const taskId = String(req.taskId)
  if (!SAFE_ID.test(taskId)) throw new Error('Invalid task id')
  const cwd = validateCheckout(checkoutsRoot, req.cwd)
  if (!UUID.test(String(req.sessionId))) throw new Error('Invalid session id')
  const rules = Array.isArray(req.allowRules) ? req.allowRules : []
  if (rules.length > 500 || rules.some((r) => typeof r !== 'string' || r.length > 10000)) throw new Error('Invalid allow rules')
  return { taskId, req: { cwd, sessionId: String(req.sessionId), resume: !!req.resume, prompt: String(req.prompt), allowRules: rules as string[] } }
}

/** Runs one `claude -p` process per prompt, chained into a single conversation via session id. */
export class AgentRunner {
  private running = new Map<string, ChildProcess>()
  /** `broker` enables interactive approval of actions the agent isn't automatically allowed to take. */
  constructor(private emit: Emit, private broker?: ApprovalBroker) {}

  send(taskId: string, req: SendRequest): void {
    if (this.running.has(taskId)) throw new Error('The agent is still working on the previous prompt')

    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', permissionMode(),
      '--append-system-prompt', APPENDED_SYSTEM_PROMPT,
      req.resume ? '--resume' : '--session-id', req.sessionId,
    ]
    // Without a broker, anything needing approval is simply denied (the headless default).
    const refsBefore = remoteRefsSnapshot(req.cwd)
    const approval = this.broker?.ready ? this.broker.beginRun(taskId, req.allowRules) : undefined
    if (approval) args.push(...approval.args)
    const child = spawn(resolveClaude(), args, { cwd: req.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...approval?.env } })
    this.running.set(taskId, child)

    let buf = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        try { this.emit(taskId, JSON.parse(line)) } catch { /* ignore non-JSON output */ }
      }
    })
    child.stderr.on('data', (c: Buffer) => { stderr = (stderr + c.toString('utf8')).slice(-2000) })
    child.stdin.on('error', () => { /* process exited early; reported via close/error */ })
    child.on('error', (e) => {
      approval?.end()
      this.running.delete(taskId)
      this.emit(taskId, { type: 'process_exit', code: -1, stderr: e.message })
    })
    child.on('close', async (code) => {
      approval?.end()
      this.running.delete(taskId)
      // If the run changed what the remote has, say so: CI is probably about to start.
      const [before, after] = await Promise.all([refsBefore, remoteRefsSnapshot(req.cwd)])
      if (before !== null && after !== null && before !== after) this.emit(taskId, { type: 'remote_updated' })
      this.emit(taskId, { type: 'process_exit', code, stderr })
    })

    // Prompt goes via stdin so it can never be mistaken for a CLI flag.
    child.stdin.end(req.prompt)
  }

  killAll() {
    for (const c of this.running.values()) c.kill()
  }
}
