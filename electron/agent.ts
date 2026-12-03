import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ApprovalBroker } from './approvals'
import { resolveBinary } from './bin'
import { buildEnv } from './env'
import { isAllowedGitUrl } from './gitUrl'
import { createSatellite, ensurePlanet, isInsidePlanets, repoNameFromUrl } from './planet'
import { APPENDED_SYSTEM_PROMPT } from './prompts'
import { devServerEnv, devServerNote } from './setup'

export type Emit = (taskId: string, event: unknown) => void

export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

export { detachFromPlanet, repairSatellite, repoNameFromUrl } from './planet'

/**
 * Creates a task's checkout (a "satellite") at <root>/<repo>/<taskId> and returns its path. It borrows its history from
 * the project's shared "planet" (created on first use, refreshed on later ones); see planet.ts.
 * onProgress receives each progress line git prints (e.g. "Receiving objects:  45% (450/1000)").
 */
export async function cloneRepo(
  root: string,
  taskId: string,
  gitUrl: string,
  onProgress: (line: string) => void = () => {},
): Promise<string> {
  if (!SAFE_ID.test(taskId)) throw new Error('Invalid task id')
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL: use an https://, ssh:// or git@host:path address')

  const dest = path.join(root, repoNameFromUrl(gitUrl), taskId)
  if (fs.existsSync(dest)) throw new Error(`Checkout already exists: ${dest}`)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  try {
    const planet = await ensurePlanet(root, gitUrl, onProgress)
    await createSatellite(planet, dest, gitUrl, onProgress)
    return dest
  } catch (e) {
    fs.rmSync(dest, { recursive: true, force: true })
    throw e
  }
}

export { resolveBinary } from './bin'

/**
 * What Claude Code (and so every command it runs) gets: the agent allow-list from env.ts, this task's dev-server port, and
 * the dev-server port. CLAUDE_CODE_SUBPROCESS_ENV_SCRUB is always removed: when it is set, Claude Code forces its permission
 * mode back to `default`, so `auto` stops working and every action asks (it can be inherited from a launching Claude session).
 */
export function agentEnv(devPort: number | undefined, guardPath: string | undefined, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const base = buildEnv('agent', source)
  delete base.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB
  return { ...base, ...(devPort ? devServerEnv(devPort, guardPath, base) : {}) }
}

function resolveClaude(): string {
  return process.env.CLAUDE_BIN ?? resolveBinary('claude') ?? 'claude'
}

/**
 * How the agent decides whether it may run a tool without asking. Default `auto`: a classifier approves benign
 * actions on its own (so e.g. `gh issue view` just runs) and the user isn't asked. Override with
 * TUSKA_PERMISSION_MODE=acceptEdits to get the stricter behaviour where only edits and a short list of
 * read-only commands run unprompted and everything else goes to the approval card. `bypassPermissions` is
 * deliberately not selectable.
 */
const PERMISSION_MODES = ['auto', 'acceptEdits', 'manual', 'plan', 'dontAsk']
export function permissionMode(env: NodeJS.ProcessEnv = process.env): string {
  const m = env.TUSKA_PERMISSION_MODE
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
  /** This task's own dev-server port (web apps only); see setup.ts. */
  devPort?: number
  /** The user's own extra instructions, appended to the system prompt after ours. */
  extraInstructions?: string
}

/** Resolves `cwd` and checks it is an existing directory inside our checkouts folder. */
export function validateCheckout(checkoutsRoot: string, cwd: unknown): string {
  const root = path.resolve(checkoutsRoot) + path.sep
  const resolved = path.resolve(String(cwd))
  // The planets (shared history) are an implementation detail: never a place an agent may run or the UI may inspect.
  if (!resolved.startsWith(root) || isInsidePlanets(checkoutsRoot, resolved) || !fs.existsSync(resolved)) throw new Error('Checkout not found')
  return resolved
}

export interface RepoState {
  /** Modified, staged or untracked files. */
  uncommitted: number
  /** Commits on any local branch that exist on no remote. */
  unpushed: number
  stashes: number
  /** The commit currently checked out (absent in a repository with no commits). */
  head?: string
}

export const git = (cwd: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile('git', args, { cwd, timeout: 20000, env: { ...buildEnv('git'), GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) =>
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
  const [status, unpushed, stash, head] = await Promise.all([
    git(cwd, ['status', '--porcelain']),
    git(cwd, ['rev-list', '--count', '--branches', '--not', '--remotes']),
    git(cwd, ['stash', 'list']),
    git(cwd, ['rev-parse', 'HEAD']).catch(() => ''),
  ])
  return { uncommitted: lines(status), unpushed: Number(unpushed.trim()) || 0, stashes: lines(stash), head: head.trim() || undefined }
}

/** Deletes a task's working copy. The shared planet it borrows from is left alone. */
export function removeCheckout(checkoutsRoot: string, cwd: unknown): void {
  fs.rmSync(validateCheckout(checkoutsRoot, cwd), { recursive: true, force: true })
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
  let devPort: number | undefined
  if (req.devPort !== undefined && req.devPort !== null) {
    if (!Number.isInteger(req.devPort) || (req.devPort as number) < 1024 || (req.devPort as number) > 65535) throw new Error('Invalid dev port')
    devPort = req.devPort as number
  }
  let extraInstructions: string | undefined
  if (req.extraInstructions !== undefined && req.extraInstructions !== null) {
    if (typeof req.extraInstructions !== 'string' || req.extraInstructions.length > 20000) throw new Error('Invalid extra instructions')
    extraInstructions = req.extraInstructions.trim() || undefined
  }
  return { taskId, req: { cwd, sessionId: String(req.sessionId), resume: !!req.resume, prompt: String(req.prompt), allowRules: rules as string[], devPort, extraInstructions } }
}

/** Runs one `claude -p` process per prompt, chained into a single conversation via session id. */
/** True if Claude already has a saved session with this id (so it must be resumed, not created again). */
export function sessionExists(sessionId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const root = path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects')
  try {
    return fs.readdirSync(root).some((d) => fs.existsSync(path.join(root, d, `${sessionId}.jsonl`)))
  } catch { return false }
}

export class AgentRunner {
  private running = new Map<string, ChildProcess>()
  /** Runs the user cut short with Interrupt, so their end is reported as deliberate rather than as a crash. */
  private interrupted = new Set<string>()
  /** `broker` enables interactive approval of actions the agent isn't automatically allowed to take. */
  constructor(private emit: Emit, private broker?: ApprovalBroker, private opts: { portGuardPath?: string } = {}) {}

  send(taskId: string, req: SendRequest): void {
    if (this.running.has(taskId)) throw new Error('The agent is still working on the previous prompt')

    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', permissionMode(),
      '--append-system-prompt', [APPENDED_SYSTEM_PROMPT, req.devPort ? devServerNote(req.cwd, req.devPort) : '', req.extraInstructions ? `Additional instructions from the user:\n${req.extraInstructions}` : ''].filter(Boolean).join('\n\n'),
      // The app's own record can be wrong (it may have missed events), so also trust what Claude has on disk.
      req.resume || sessionExists(req.sessionId) ? '--resume' : '--session-id', req.sessionId,
    ]
    // Without a broker, anything needing approval is simply denied (the headless default).
    const refsBefore = remoteRefsSnapshot(req.cwd)
    const approval = this.broker?.ready ? this.broker.beginRun(taskId, req.allowRules) : undefined
    if (approval) args.push(...approval.args)
    const child = spawn(resolveClaude(), args, { cwd: req.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: agentEnv(req.devPort, this.opts.portGuardPath) })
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
      this.interrupted.delete(taskId)
      this.emit(taskId, { type: 'process_exit', code: -1, stderr: e.message })
    })
    child.on('close', async (code) => {
      approval?.end()
      this.running.delete(taskId)
      const deliberate = this.interrupted.delete(taskId)
      const exit = { type: 'process_exit', code, stderr, ...(deliberate ? { interrupted: true } : {}) }
      // A deliberate stop reports its exit straight away: the run is already over (the CLI may even have reported a
      // result), so the user can send the next prompt, and a slow remote check must not let this exit land on that new run.
      if (deliberate) this.emit(taskId, exit)
      // If the run changed what the remote has, say so: CI is probably about to start.
      const [before, after] = await Promise.all([refsBefore, remoteRefsSnapshot(req.cwd)])
      if (before !== null && after !== null && before !== after) this.emit(taskId, { type: 'remote_updated' })
      if (!deliberate) this.emit(taskId, exit)
    })

    // Prompt goes via stdin so it can never be mistaken for a CLI flag.
    child.stdin.end(req.prompt)
  }

  /** Stops the task's agent mid-run (the session stays on disk, so the next prompt continues it). False if nothing was running. */
  interrupt(taskId: string): boolean {
    const child = this.running.get(taskId)
    if (!child) return false
    this.interrupted.add(taskId)
    child.kill()
    return true
  }

  /** Ids of the tasks whose agent process is running now. */
  runningIds(): string[] { return [...this.running.keys()] }

  killAll() {
    for (const c of this.running.values()) c.kill()
  }
}
