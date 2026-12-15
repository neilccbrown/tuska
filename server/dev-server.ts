/**
 * Local dev backend: lets the app run agents when opened in a normal browser (`npm run dev`).
 * It exposes the same capabilities as the Electron main process, reusing its code.
 *
 * Protocol (all under /api, reached through the Vite dev proxy):
 *   GET  /api/info    -> { version, details }
 *   GET  /api/state   -> saved state JSON text, or 204 if none
 *   PUT  /api/state   -> saves the request body
 *   GET  /api/dogfood/status -> { updatedAt, behind } (dogfood mode only: HEAD commit time, and commits behind upstream after a git fetch)
 *   GET  /api/dogfood/cache-anomalies -> CacheAnomaly[] (dogfood mode only: the ones recorded)
 *   POST /api/dogfood/cache-anomaly (CacheAnomaly) -> {} (dogfood mode only: adds it to cache-anomalies.jsonl in the data folder)
 *   POST /api/dogfood/update -> DogfoodResult (dogfood mode only: git pull --ff-only on the app's own repo, npm ci if dependencies changed, then asks scripts/dev.mjs to restart everything)
 *   POST /api/clone   { taskId, gitUrl } -> { path }
 *   POST /api/project-search { gitUrl, query, matchCase } -> { matches: { path, line, text }[], truncated } (literal text search of the file contents in the project's planet)
 *   POST /api/project-file { gitUrl, path } -> FileRead (one file as committed in the planet; read-only)
 *   POST /api/checkout-files { cwd } -> { files } (a task's checkout: tracked files plus new, non-ignored ones)
 *   POST /api/checkout-search { cwd, query, matchCase } -> like project-search, but over the checkout's current files
 *   POST /api/checkout-file { cwd, path } -> FileRead (a file in a task's checkout, as on disk now)
 *   POST /api/checkout-file-write { cwd, path, text, baseVersion, force? } -> { ok, version } | { ok: false, conflict: true } (the only way files are edited; only ever in a checkout, never the planet)
 *   POST /api/open-folder { cwd } -> 204 (shows a task's checkout in the system file manager)
 *   POST /api/open-terminal { cwd, command? } -> 204 (opens a terminal in a task's checkout: the configured command, else the system's standard terminal)
 *   POST /api/history { gitUrl } | { cwd } -> { commits, truncated } (the newest commits of the project's planet, updated first, or of a task's checkout)
 *   POST /api/commit { gitUrl | cwd, sha } -> { subject, body, files, truncated } (one of those commits: its message and what it changed)
 *   POST /api/commit-summary { gitUrl | cwd, sha, harness? } -> { summary } (asks a throwaway tool-less run of the coding agent what the commit changed)
 *   POST /api/probe { gitUrl } -> { webApp?, devCommands, planetCreated }
 *   POST /api/discard-planet { gitUrl } -> { removed }
 *   POST /api/project-files { gitUrl } -> { files } (updates the project's planet from its remote, then lists the files committed there)
 *   POST /api/repo-state { cwd, targetBranch? } -> { uncommitted, unpushed, stashes }
 *   POST /api/refresh-planet { gitUrl, minutes } -> { refreshed } (updates the project's planet from its remote unless that happened within the last `minutes`)
 *   POST /api/remove-checkout { cwd } -> 204 (deletes a task's working copy)
 *   POST /api/commit-ci { ciUrl, sha } -> { state: 'none'|'pending'|'passed'|'failed', runs, failedName? }
 *   POST /api/commits-ci { ciUrl, shas } -> { [sha]: CommitCi } (one lookup for many commits)
 *   POST /api/commits-prs { prUrl, shas } -> { [sha]: { url, number } | null } (the pull request each commit is part of)
 *   POST /api/default-branch-ci { ciUrl, shas } -> { ci, contained } | null (CI on the default branch's head, and which of `shas` it includes)
 *   POST /api/repo-stats { issuesUrl, ciUrl } -> { issues?, ciQueued?, ciRunning?, errors }
 *   POST /api/ci-runs { ciUrl, page? } -> CiRunList (recent CI runs, to pick a failed one to fix)
 *   POST /api/issues { repoUrl, search?, state?, page? } -> IssueList (tracker-neutral issues; see electron/issues.ts)
 *   POST /api/pulls { repoUrl, search?, state?, page? } -> PullRequestList (see electron/pulls.ts)
 *   POST /api/pulls/draft-review { url, summary?, comments } -> DraftReviewResult (files a pending review)
 *   GET  /api/gitlab/accounts -> GitLabAccounts (the GitLabs signed in to, or with an Application ID; see electron/gitlabAuth.ts)
 *   POST /api/gitlab/sign-in { url, clientId? } -> { authorizeUrl } (starts signing in; the page opens that URL, and GitLab sends the browser back to 127.0.0.1)
 *   POST /api/gitlab/sign-out { base } -> 204
 *   POST /api/setup { taskId, cwd, takenPorts } -> SetupResult (installs dependencies, assigns a dev-server port; progress over SSE)
 *   POST /api/devserver/start { taskId, cwd, port, command } -> 204 (runs the project's dev server in the checkout on the task's port; status arrives as `dev_server` agent events)
 *   POST /api/devserver/stop { taskId } -> 204
 *   POST /api/agent-check { harness? } -> { ok: true } | { ok: false, problem: 'missing' | 'signed-out' } (is that coding agent's CLI installed and signed in?)
 *   POST /api/agent-models { harness } -> AgentModel[] (the models that coding agent offers, and each one's effort levels)
 *   POST /api/agent-sign-in -> 204 (opens a terminal running `claude auth login`)
 *   POST /api/runcommand/start { taskId, cwd, command } -> 204 (runs the project's run command in the checkout; output and the end arrive as `run_command` agent events)
 *   POST /api/runcommand/stop { taskId } -> 204
 *   POST /api/approve { id, allow, remember?, message? } -> 204 (answers a paused agent's permission request)
 *   POST /api/summarize { command, description?, output?, failed? } -> { summary } (asks a small tool-less Claude run what the command was for; only called when the user opens a call)
 *   POST /api/send    { taskId, cwd, sessionId, resume, prompt } -> 204
 *   POST /api/progress { context, elapsedSeconds } -> { answer } (a small tool-less Claude run describes what the agent is doing; only called when the user presses Progress?)
 *   POST /api/interrupt { taskId } -> { interrupted } (kills the task's running agent; the next prompt resumes its session)
 *   POST /api/search { query, digest } -> { answer } (a small tool-less Claude run picks matching conversations; only called when the user chooses AI search)
 *   GET  /api/events  -> Server-Sent Events: `data: {"kind":"agent"|"progress", taskId, ...}`
 *
 * SECURITY: this can clone repos and run an agent, so it must not be reachable by other web pages.
 * It binds to 127.0.0.1 only, rejects unexpected Host headers (DNS rebinding), rejects foreign
 * Origins, and requires a custom header (which cross-origin pages can't send without a CORS preflight).
 *
 * Remote mode (TUSKA_REMOTE=1 or TUSKA_HOST; see docs/remote.md) lets other machines in, behind a reverse proxy that supplies TLS.
 * The backend still listens on 127.0.0.1 (the proxy and Vite reach it there), but now it
 * requires a password: POST /api/auth/login { password } sets a session cookie, and everything else answers 401 without one.
 *   GET  /api/auth/status -> { required, authenticated }
 *   POST /api/auth/login  { password } -> 204 + cookie (401 wrong password, 429 too many attempts)
 *   POST /api/auth/logout -> 204
 * Any Host is accepted then (the password guards it, and a DNS-rebinding page has no cookie), but an Origin must be the page's own.
 */
import http from 'node:http'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { ApprovalBroker } from '../electron/approvals'
import { allowFile, setAuditLog } from '../electron/safeRm'
import { AgentRunner } from '../electron/agent'
import { configureGitLabAuth } from '../electron/gitlabAuth'
import { DevServerRunner } from '../electron/devserver'
import { killSetups } from '../electron/setup'
import { CACHE_ANOMALY_LOG } from '../electron/dogfood'
import { createHttpBackend } from '../electron/httpBackend'
import { RemoteAuth, remoteSettings } from '../electron/remoteAuth'
import { StateHub } from '../electron/stateHub'
import { devDataDir } from './dataDir'

const PORT = Number(process.env.TUSKA_SERVER_PORT ?? 8787)
const WEB_PORT = Number(process.env.TUSKA_WEB_PORT ?? 5173)
/** The version in package.json (a 0.0.0 placeholder in the repo; releases stamp the real one from the tag), as Electron reports it. */
const APP_VERSION: string = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const DATA_DIR = devDataDir(fileURLToPath(new URL('..', import.meta.url)))
setAuditLog(path.join(DATA_DIR, 'audit.log'))
// No OS keychain here, so GitLab sign-ins are kept as plain text, readable only by the user (as `gh` and `glab` do without one).
configureGitLabAuth({ file: path.join(DATA_DIR, 'gitlab-auth.json') })
if (process.env.TUSKA_RESTART_FILE) allowFile(process.env.TUSKA_RESTART_FILE) // named by the supervisor, so it is ours to write

const remote = remoteSettings() // throws, so the backend refuses to start, if remote mode has no usable password
const auth = remote ? new RemoteAuth(path.join(DATA_DIR, 'remote-auth.json'), remote.password) : undefined
await auth?.ready

// Set once the backend exists; agent events before that (none can happen) would have nowhere to go.
let broadcast: (msg: object) => void = () => undefined
const emitAgentEvent = (taskId: string, event: unknown) => broadcast({ kind: 'agent', taskId, event })
const portGuardPath = fileURLToPath(new URL('../electron/port-guard.cjs', import.meta.url))
const broker = new ApprovalBroker((r) => emitAgentEvent(r.taskId, { type: 'approval_request', ...r }), (taskId, action) => emitAgentEvent(taskId, { type: 'ui_request', action }))
const runner = new AgentRunner(emitAgentEvent, broker, { portGuardPath })
const runCommands = new DevServerRunner(emitAgentEvent, { kind: 'run' })
const devServers = new DevServerRunner(emitAgentEvent, { portGuardPath })
await broker.start()

const backend = createHttpBackend({
  checkouts: path.join(DATA_DIR, 'checkouts'),
  hub: new StateHub(path.join(DATA_DIR, 'state.json')),
  details: `dev server, data in ${DATA_DIR}`,
  cacheAnomalyLog: path.join(DATA_DIR, CACHE_ANOMALY_LOG),
  appVersion: APP_VERSION,
  /** Dogfood mode (`npm run dogfood`): the app may pull its own repository and restart. TUSKA_DOGFOOD_REPO is for tests. */
  dogfood: process.env.TUSKA_DOGFOOD === '1',
  selfDir: process.env.TUSKA_DOGFOOD_REPO ?? fileURLToPath(new URL('..', import.meta.url)),
  telemetryDefault: false,
  runner, broker, runCommands, devServers, auth,
  hosts: new Set(['localhost', '127.0.0.1'].flatMap((h) => [PORT, WEB_PORT].map((p) => `${h}:${p}`))),
  origins: new Set(['localhost', '127.0.0.1'].map((h) => `http://${h}:${WEB_PORT}`)),
})
broadcast = backend.broadcast

const server = http.createServer(backend.listener)
server.listen(PORT, '127.0.0.1', () => console.log(`[dev-server] http://127.0.0.1:${PORT}  data: ${DATA_DIR}`))
process.on('SIGINT', () => { runner.killAll(); devServers.killAll(); runCommands.killAll(); killSetups(); broker.stop(); process.exit(0) })
process.on('SIGTERM', () => { runner.killAll(); devServers.killAll(); runCommands.killAll(); killSetups(); broker.stop(); process.exit(0) })
