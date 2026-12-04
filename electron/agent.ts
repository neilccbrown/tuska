import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ApprovalBroker } from './approvals'
import { resolveBinary } from './bin'
import { readCommandDescriptions, readDefaultEffort } from './commands'
import { buildEnv } from './env'
import { isAllowedGitUrl } from './gitUrl'
import { createSatellite, ensurePlanet, listPlanetFiles, searchPlanetContent, readPlanetFile, type ContentSearchResult, type FileRead, isInsidePlanets, planetPath, repoNameFromUrl } from './planet'
import { APPENDED_SYSTEM_PROMPT } from './prompts'
import { detectProject, repoFilesFromGit, devServerEnv, devServerNote, type ProjectDetection } from './setup'

export type Emit = (taskId: string, event: unknown) => void

export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

export { detachFromPlanet, repairSatellite, repoNameFromUrl } from './planet'

/** Clones in progress, so one can be cancelled. */
const cloning = new Map<string, AbortController>()

/** Stops a task's clone, if one is running; its half-made folder is deleted and the clone rejects. */
export function cancelClone(taskId: string): void {
  cloning.get(String(taskId))?.abort()
}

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
  const ctl = new AbortController()
  cloning.set(taskId, ctl)
  try {
    const planet = await ensurePlanet(root, gitUrl, onProgress, ctl.signal)
    await createSatellite(planet, dest, gitUrl, onProgress, ctl.signal)
    return dest
  } catch (e) {
    fs.rmSync(dest, { recursive: true, force: true })
    throw e
  } finally {
    if (cloning.get(taskId) === ctl) cloning.delete(taskId)
  }
}

/**
 * The new-project wizard's first step: makes (or refreshes) the project's planet, the shared history, and reads it
 * directly, with no checkout, to detect a web project. The planet stays, so the first task is quick; `planetCreated`
 * says whether this call made it, which is what lets a cancelled wizard remove it again.
 */
export async function probeRepo(root: string, gitUrl: string, onProgress: (line: string) => void = () => {}): Promise<ProjectDetection & { planetCreated: boolean }> {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL: use an https://, ssh:// or git@host:path address')
  const planetCreated = !fs.existsSync(planetPath(root, gitUrl))
  const planet = await ensurePlanet(root, gitUrl, onProgress)
  return { ...detectProject(await repoFilesFromGit(planet)), planetCreated }
}

/**
 * Deletes a project's planet, for a wizard that was cancelled after making it. Refuses (returns false) if any
 * checkout of a repository with that name exists, since satellites borrow their history from the planet.
 */
export function discardPlanet(root: string, gitUrl: string): boolean {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL')
  const checkouts = path.join(root, repoNameFromUrl(gitUrl))
  if (fs.existsSync(checkouts) && fs.readdirSync(checkouts).length) return false
  const planet = planetPath(root, gitUrl)
  if (!isInsidePlanets(root, planet)) return false
  fs.rmSync(planet, { recursive: true, force: true })
  return true
}

/** The files in the project's planet repository, after updating it from the remote. */
export async function listProjectFiles(root: string, gitUrl: string, onProgress: (line: string) => void = () => {}): Promise<string[]> {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL: use an https://, ssh:// or git@host:path address')
  return listPlanetFiles(root, gitUrl, onProgress)
}

/** Searches the file contents in a project's planet (as left by listProjectFiles) for literal text. */
export async function searchProjectContent(root: string, gitUrl: string, query: string, matchCase: boolean): Promise<ContentSearchResult> {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL')
  return searchPlanetContent(root, gitUrl, query, matchCase)
}

/** One file as committed in a project's planet (read-only). */
export async function readProjectFile(root: string, gitUrl: string, file: string): Promise<FileRead> {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL')
  return readPlanetFile(root, gitUrl, file)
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

export type ClaudeCheck = { ok: true } | { ok: false; problem: 'missing' | 'signed-out' }

/** Reads `claude auth status` output: only an explicit `loggedIn: false` counts as signed out, so an unfamiliar CLI never false-alarms. */
export function parseAuthStatus(stdout: string): ClaudeCheck {
  try {
    return JSON.parse(stdout)?.loggedIn === false ? { ok: false, problem: 'signed-out' } : { ok: true }
  } catch { return { ok: true } }
}

function run(bin: string, args: string[]): Promise<{ err: { code?: string | number } | null; stdout: string }> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 15000, env: agentEnv(undefined, undefined) }, (err, stdout) => resolve({ err, stdout: String(stdout ?? '') }))
  })
}

/** Is the `claude` CLI installed, and signed in? Used at startup to warn before the first prompt fails. */
export async function checkClaude(): Promise<ClaudeCheck> {
  const bin = resolveClaude()
  const v = await run(bin, ['--version'])
  if (v.err?.code === 'ENOENT') return { ok: false, problem: 'missing' }
  // `auth status` exits non-zero when signed out but still prints the JSON, so read stdout whatever the exit code.
  return parseAuthStatus((await run(bin, ['auth', 'status'])).stdout)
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

/**
 * Keeps a cloned repository's own Claude Code configuration from running. `claude -p` never shows a trust dialog, so a
 * repository's `.claude/settings.json` hooks (and `.mcp.json` servers it switches on) would run commands on the user's
 * machine as soon as any agent starts in the checkout. Reading settings from the user's own files only stops that, while
 * the repository's CLAUDE.md still applies and the user's own MCP servers still load. Its `permissions.allow` rules
 * are already ignored by Claude Code in a workspace the user has not trusted.
 *
 * TUSKA_TRUST_PROJECT_CONFIG=1 turns this off, for people who rely on their projects' own hooks and settings and trust
 * every repository they add.
 */
export function projectConfigArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  return env.TUSKA_TRUST_PROJECT_CONFIG === '1' ? [] : ['--setting-sources', 'user']
}

/** Hosts the sandboxed agent may reach: git hosting and the usual package registries. More via TUSKA_SANDBOX_DOMAINS. */
const SANDBOX_DOMAINS = [
  'github.com', '*.github.com', '*.githubusercontent.com', 'gitlab.com', 'bitbucket.org',
  'registry.npmjs.org', '*.npmjs.org', 'registry.yarnpkg.com', 'pypi.org', 'files.pythonhosted.org', 'crates.io', 'static.crates.io', 'proxy.golang.org',
]
/** Folders holding credentials, which a sandboxed command may not read. */
const SANDBOX_DENY_READ = ['~/.ssh', '~/.aws', '~/.gnupg', '~/.config/gh', '~/.netrc', '~/.npmrc', '~/.docker/config.json']

/**
 * TUSKA_SANDBOX=1 runs the agent's shell commands inside Claude Code's own OS sandbox (Seatbelt on macOS, bubblewrap on
 * Linux/WSL2): they can write only inside the task's checkout and the temp folder, cannot read credential folders, and can
 * reach only the hosts above (plus TUSKA_SANDBOX_DOMAINS, comma-separated). `git` and `gh` stay outside it because they
 * need the user's ssh and gh credentials to push. It covers the agent's shell commands only, not Claude's file tools, MCP
 * servers or hooks, nor the dependency installs and dev servers the app starts itself. Off by default: it can break
 * tools that write elsewhere (global caches) or reach other hosts. If it cannot start, the run fails rather than going
 * unsandboxed.
 */
export function sandboxArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.TUSKA_SANDBOX !== '1') return []
  const extra = (env.TUSKA_SANDBOX_DOMAINS ?? '').split(',').map((d) => d.trim()).filter(Boolean)
  return ['--settings', JSON.stringify({
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      excludedCommands: ['git *', 'gh *'],
      network: { allowedDomains: [...SANDBOX_DOMAINS, ...extra], allowLocalBinding: true },
      filesystem: { denyRead: SANDBOX_DENY_READ },
    },
  })]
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
  /** `--model` value (an alias such as "opus"); Claude's default when absent. */
  model?: string
  /** `--effort` level; Claude's default when absent. */
  effort?: string
}

export const MODEL_VALUE = /^[A-Za-z0-9][A-Za-z0-9._\-\[\]]{0,63}$/
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']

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
  /** Lines added / removed as a pull request against the upstream default branch would show them: working copy vs the merge-base (HEAD if there is no upstream). Untracked files only count once `git add`ed. */
  added: number
  removed: number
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

/** A branch name the user may configure as the diff target: plain ref characters only, never something git could read as an option. */
const SAFE_REF = /^[\w][\w./-]{0,199}$/

/**
 * The branch a pull request would be measured against: the `preferred` one if it exists in this checkout, else the
 * upstream default branch (origin/HEAD, then origin/main, origin/master), else undefined.
 */
export async function findBaseBranch(cwd: string, preferred?: unknown): Promise<string | undefined> {
  const tryGit = (args: string[]) => git(cwd, args).then((o) => o.trim(), () => '')
  const head = await tryGit(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  const wanted = typeof preferred === 'string' && SAFE_REF.test(preferred.trim()) ? [preferred.trim()] : []
  for (const c of [...wanted, head, 'origin/main', 'origin/master'].filter(Boolean)) {
    if (await tryGit(['rev-parse', '--verify', '--quiet', `${c}^{commit}`])) return c
  }
  return undefined
}

/** Sums `git diff --numstat` output (binary files show "-" and count as 0). */
export function sumNumstat(out: string): { added: number; removed: number } {
  let added = 0, removed = 0
  for (const l of out.split('\n')) {
    const [a, r] = l.split('\t')
    added += Number(a) || 0
    removed += Number(r) || 0
  }
  return { added, removed }
}

const lines = (s: string) => s.split('\n').filter((l) => l.trim()).length

/** Work that exists only in this checkout. "Unpushed" is judged against the remote refs as last fetched. */
export async function getRepoState(cwd: string, targetBranch?: unknown): Promise<RepoState> {
  const base = await findBaseBranch(cwd, targetBranch)
  const mergeBase = base ? (await git(cwd, ['merge-base', 'HEAD', base]).catch(() => '')).trim() : ''
  const [status, unpushed, stash, head, numstat] = await Promise.all([
    git(cwd, ['status', '--porcelain']),
    git(cwd, ['rev-list', '--count', '--branches', '--not', '--remotes']),
    git(cwd, ['stash', 'list']),
    git(cwd, ['rev-parse', 'HEAD']).catch(() => ''),
    git(cwd, ['diff', mergeBase || 'HEAD', '--numstat']).catch(() => ''),
  ])
  return { uncommitted: lines(status), unpushed: Number(unpushed.trim()) || 0, stashes: lines(stash), ...sumNumstat(numstat), head: head.trim() || undefined }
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
  let model: string | undefined
  if (req.model !== undefined && req.model !== null && req.model !== '') {
    if (typeof req.model !== 'string' || !MODEL_VALUE.test(req.model)) throw new Error('Invalid model')
    model = req.model
  }
  let effort: string | undefined
  if (req.effort !== undefined && req.effort !== null && req.effort !== '') {
    if (typeof req.effort !== 'string' || !EFFORT_LEVELS.includes(req.effort)) throw new Error('Invalid effort level')
    effort = req.effort
  }
  return { taskId, req: { cwd, sessionId: String(req.sessionId), resume: !!req.resume, prompt: String(req.prompt), allowRules: rules as string[], devPort, extraInstructions, model, effort } }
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
      ...projectConfigArgs(),
      ...sandboxArgs(),
      ...(req.model ? ['--model', req.model] : []),
      ...(req.effort ? ['--effort', req.effort] : []),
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
        try {
          const ev = JSON.parse(line)
          // The CLI lists "/" commands by name only; add the descriptions found in skill and command files.
          if (ev?.type === 'system' && ev.subtype === 'init' && Array.isArray(ev.slash_commands)) ev.command_descriptions = readCommandDescriptions(req.cwd)
          if (ev?.type === 'system' && ev.subtype === 'init') ev.default_effort = readDefaultEffort() // the CLI does not say which effort it runs at
          this.emit(taskId, ev)
        } catch { /* ignore non-JSON output */ }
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
