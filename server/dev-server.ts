/**
 * Local dev backend: lets the app run agents when opened in a normal browser (`npm run dev`).
 * It exposes the same capabilities as the Electron main process, reusing its code.
 *
 * Protocol (all under /api, reached through the Vite dev proxy):
 *   GET  /api/info    -> { version, details }
 *   GET  /api/state   -> saved state JSON text, or 204 if none
 *   PUT  /api/state   -> saves the request body
 *   GET  /api/dogfood/status -> { updatedAt, behind } (dogfood mode only: HEAD commit time, and commits behind upstream after a git fetch)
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
 */
import http from 'node:http'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { ApprovalBroker, cleanAnswers, type Decision } from '../electron/approvals'
import { findForkParent } from '../electron/github'
import { allowFile, setAuditLog } from '../electron/safeRm'
import { AgentRunner, SAFE_ID, updateCheckout, cloneRepo, cancelClone, listProjectFiles, searchProjectContent, readProjectFile, discardPlanet, changeOrigin, getRepoState, refreshProjectPlanet, probeRepo, removeCheckout, repairSatellite, validateCheckout, validateSend, signInClaude } from '../electron/agent'
import { checkoutHistory, commitDetail, projectDir, projectHistory } from '../electron/history'
import { summarizeCommit } from '../electron/commitSummary'
import { listCheckoutFiles, resolveInCheckout, readCheckoutFile, saveAttachment, searchCheckoutContent, writeCheckoutFile } from '../electron/files'
import { getCommitCi, getCommitsCi, getCommitsPrs, getDefaultBranchCi, getRepoStats, listCiRuns } from '../electron/forge'
import { planetHeadSha } from '../electron/planet'
import { listIssues } from '../electron/issues'
import { createDraftReview, listPullRequests } from '../electron/pulls'
import { configureGitLabAuth, gitlabAccounts, gitlabSignOut, startGitLabSignIn } from '../electron/gitlabAuth'
import { askAiSearch, validateAiSearch } from '../electron/aiSearch'
import { askProgress, validateProgress } from '../electron/progress'
import { summarizeCommand, validateSummarize } from '../electron/summarize'
import { isHarnessId } from '../electron/agentEvents'
import { DevServerRunner, validateDevStart, validateRunStart } from '../electron/devserver'
import { requestRestart, selfStatus, updateSelf } from '../electron/dogfood'
import { killSetups, setupCheckout } from '../electron/setup'
import { openFile, openFolder, openTerminal } from '../electron/tools'
import { loadState, saveState } from '../electron/state'
import { sendTelemetry } from '../electron/telemetry'
import { devDataDir } from './dataDir'

const PORT = Number(process.env.TUSKA_SERVER_PORT ?? 8787)
const WEB_PORT = Number(process.env.TUSKA_WEB_PORT ?? 5173)
/** The version in package.json (a 0.0.0 placeholder in the repo; releases stamp the real one from the tag), as Electron reports it. */
const APP_VERSION: string = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const DATA_DIR = devDataDir(fileURLToPath(new URL('..', import.meta.url)))
const CHECKOUTS = path.join(DATA_DIR, 'checkouts')
const STATE_FILE = path.join(DATA_DIR, 'state.json')
setAuditLog(path.join(DATA_DIR, 'audit.log'))
// No OS keychain here, so GitLab sign-ins are kept as plain text, readable only by the user (as `gh` and `glab` do without one).
configureGitLabAuth({ file: path.join(DATA_DIR, 'gitlab-auth.json') })
if (process.env.TUSKA_RESTART_FILE) allowFile(process.env.TUSKA_RESTART_FILE) // named by the supervisor, so it is ours to write
/** Dogfood mode (`npm run dogfood`): the app may pull its own repository and restart. TUSKA_DOGFOOD_REPO is for tests. */
const DOGFOOD = process.env.TUSKA_DOGFOOD === '1'
const SELF_DIR = process.env.TUSKA_DOGFOOD_REPO ?? fileURLToPath(new URL('..', import.meta.url))
const MAX_BODY = 64 * 1024 * 1024

const hosts = new Set(['localhost', '127.0.0.1'].flatMap((h) => [PORT, WEB_PORT].map((p) => `${h}:${p}`)))
const origins = new Set(['localhost', '127.0.0.1'].map((h) => `http://${h}:${WEB_PORT}`))

const sseClients = new Set<http.ServerResponse>()
function broadcast(msg: object) {
  const line = `data: ${JSON.stringify(msg)}\n\n`
  for (const c of sseClients) c.write(line)
}
const emitAgentEvent = (taskId: string, event: unknown) => broadcast({ kind: 'agent', taskId, event })
const broker = new ApprovalBroker((r) => emitAgentEvent(r.taskId, { type: 'approval_request', ...r }))
const runner = new AgentRunner(emitAgentEvent, broker, { portGuardPath: fileURLToPath(new URL('../electron/port-guard.cjs', import.meta.url)) })
const runCommands = new DevServerRunner(emitAgentEvent, { kind: 'run' })
const devServers = new DevServerRunner(emitAgentEvent, { portGuardPath: fileURLToPath(new URL('../electron/port-guard.cjs', import.meta.url)) })
await broker.start()

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) { reject(new Error('Request too large')); req.destroy() } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost')

  if (!req.headers.host || !hosts.has(req.headers.host)) return json(res, 403, { error: 'Bad Host header' })
  if (req.headers.origin && !origins.has(req.headers.origin)) return json(res, 403, { error: 'Bad Origin' })
  if (req.headers['x-tuska'] !== '1' && url.pathname !== '/api/events') return json(res, 403, { error: 'Missing client header' })

  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    res.write(': connected\n\n')
    // Tells the page which agents are really running, so it can tell if it missed events while disconnected.
    res.write(`data: ${JSON.stringify({ kind: 'hello', running: runner.runningIds(), devServers: devServers.runningIds(), runs: runCommands.runningIds() })}\n\n`)
    sseClients.add(res)
    const ping = setInterval(() => res.write(': ping\n\n'), 20000)
    req.on('close', () => { clearInterval(ping); sseClients.delete(res) })
    return
  }
  if (req.method === 'GET' && url.pathname === '/api/info') {
    return json(res, 200, { version: APP_VERSION, details: `dev server, data in ${DATA_DIR}`, dogfood: DOGFOOD })
  }
  if (req.method === 'GET' && url.pathname === '/api/state') {
    const text = loadState(STATE_FILE)
    return text === null ? void res.writeHead(204).end() : void res.writeHead(200, { 'content-type': 'text/plain' }).end(text)
  }
  if (req.method === 'PUT' && url.pathname === '/api/state') {
    saveState(STATE_FILE, await readBody(req))
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/telemetry') {
    // The dev server (and so dogfood) is for developing Tuska: it never uses the built-in endpoint.
    return json(res, 200, { sent: await sendTelemetry(JSON.parse(await readBody(req)), APP_VERSION, { useDefault: false }) })
  }
  if (req.method === 'GET' && url.pathname === '/api/dogfood/status') {
    if (!DOGFOOD) return json(res, 404, { error: 'Dogfood mode is off. Start the app with `npm run dogfood`.' })
    return json(res, 200, await selfStatus(SELF_DIR))
  }
  if (req.method === 'POST' && url.pathname === '/api/dogfood/update') {
    if (!DOGFOOD) return json(res, 404, { error: 'Dogfood mode is off. Start the app with `npm run dogfood`.' })
    const result = await updateSelf(SELF_DIR)
    requestRestart(process.env.TUSKA_RESTART_FILE, result.needsInstall) // after the pull: a failed pull leaves the running app alone
    return json(res, 200, result)
  }
  if (req.method === 'POST' && url.pathname === '/api/clone') {
    const { taskId, gitUrl, upstreamUrl } = JSON.parse(await readBody(req))
    const dest = await cloneRepo(CHECKOUTS, String(taskId), String(gitUrl), (line) => broadcast({ kind: 'progress', taskId, line }), typeof upstreamUrl === 'string' ? upstreamUrl : undefined)
    return json(res, 200, { path: dest })
  }
  if (req.method === 'POST' && url.pathname === '/api/update-checkout') {
    const { cwd, gitUrl, upstreamUrl } = JSON.parse(await readBody(req))
    return json(res, 200, await updateCheckout(CHECKOUTS, cwd, String(gitUrl), typeof upstreamUrl === 'string' ? upstreamUrl : undefined))
  }
  if (req.method === 'POST' && url.pathname === '/api/clone/cancel') {
    cancelClone(String(JSON.parse(await readBody(req)).taskId))
    return json(res, 200, {})
  }
  if (req.method === 'POST' && url.pathname === '/api/project-files') {
    const { gitUrl } = JSON.parse(await readBody(req))
    return json(res, 200, { files: await listProjectFiles(CHECKOUTS, String(gitUrl)) })
  }
  if (req.method === 'POST' && url.pathname === '/api/project-search') {
    const { gitUrl, query, matchCase } = JSON.parse(await readBody(req))
    return json(res, 200, await searchProjectContent(CHECKOUTS, String(gitUrl), String(query), !!matchCase))
  }
  if (req.method === 'POST' && url.pathname === '/api/project-file') {
    const { gitUrl, path: file } = JSON.parse(await readBody(req))
    return json(res, 200, await readProjectFile(CHECKOUTS, String(gitUrl), String(file)))
  }
  if (req.method === 'POST' && url.pathname === '/api/checkout-files') {
    const { cwd } = JSON.parse(await readBody(req))
    return json(res, 200, { files: await listCheckoutFiles(validateCheckout(CHECKOUTS, cwd)) })
  }
  if (req.method === 'POST' && url.pathname === '/api/history') {
    const { gitUrl, cwd } = JSON.parse(await readBody(req))
    if (cwd === undefined) return json(res, 200, await projectHistory(CHECKOUTS, String(gitUrl)))
    const dir = validateCheckout(CHECKOUTS, cwd)
    await repairSatellite(CHECKOUTS, dir) // history needs the shared objects
    return json(res, 200, await checkoutHistory(dir))
  }
  if (req.method === 'POST' && (url.pathname === '/api/commit' || url.pathname === '/api/commit-summary')) {
    const { gitUrl, cwd, sha, harness } = JSON.parse(await readBody(req))
    const dir = cwd === undefined ? projectDir(CHECKOUTS, String(gitUrl)) : validateCheckout(CHECKOUTS, cwd)
    if (url.pathname === '/api/commit') return json(res, 200, await commitDetail(dir, String(sha)))
    return json(res, 200, { summary: await summarizeCommit(dir, String(sha), isHarnessId(harness) ? harness : 'claude') })
  }
  if (req.method === 'POST' && url.pathname === '/api/checkout-search') {
    const { cwd, query, matchCase } = JSON.parse(await readBody(req))
    return json(res, 200, await searchCheckoutContent(validateCheckout(CHECKOUTS, cwd), String(query), !!matchCase))
  }
  if (req.method === 'POST' && url.pathname === '/api/checkout-file') {
    const { cwd, path: file } = JSON.parse(await readBody(req))
    return json(res, 200, readCheckoutFile(validateCheckout(CHECKOUTS, cwd), file))
  }
  if (req.method === 'POST' && url.pathname === '/api/checkout-file-write') {
    const { cwd, path: file, text, baseVersion, force } = JSON.parse(await readBody(req))
    return json(res, 200, writeCheckoutFile(validateCheckout(CHECKOUTS, cwd), file, text, baseVersion, !!force))
  }
  if (req.method === 'POST' && url.pathname === '/api/attach') {
    const { cwd, name, data } = JSON.parse(await readBody(req))
    return json(res, 200, saveAttachment(validateCheckout(CHECKOUTS, cwd), name, data))
  }
  if (req.method === 'POST' && url.pathname === '/api/open-file') {
    const { cwd, path: file } = JSON.parse(await readBody(req))
    await openFile(resolveInCheckout(validateCheckout(CHECKOUTS, cwd), file))
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/open-folder') {
    const { cwd } = JSON.parse(await readBody(req))
    await openFolder(validateCheckout(CHECKOUTS, cwd))
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/open-terminal') {
    const { cwd, command } = JSON.parse(await readBody(req))
    await openTerminal(validateCheckout(CHECKOUTS, cwd), typeof command === 'string' ? command : undefined)
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/send') {
    const v = validateSend(CHECKOUTS, JSON.parse(await readBody(req)))
    await repairSatellite(CHECKOUTS, v.req.cwd) // rebuilds the shared history if it was deleted by hand
    runner.send(v.taskId, v.req)
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/setup') {
    const { taskId, cwd, takenPorts, phase, fastInstall } = JSON.parse(await readBody(req))
    const dir = validateCheckout(CHECKOUTS, cwd)
    const taken = Array.isArray(takenPorts) ? takenPorts.filter((p: unknown): p is number => Number.isInteger(p)) : []
    return json(res, 200, await setupCheckout(dir, { takenPorts: taken, phase: phase === 'install' || phase === 'port' ? phase : 'all', fastInstall: fastInstall === true, onProgress: (line) => broadcast({ kind: 'progress', taskId, line }) }))
  }
  if (req.method === 'POST' && url.pathname === '/api/fork-parent') {
    const { gitUrl } = JSON.parse(await readBody(req))
    return json(res, 200, { parent: await findForkParent(String(gitUrl)).catch(() => undefined) })
  }
  if (req.method === 'POST' && url.pathname === '/api/probe') {
    const { gitUrl } = JSON.parse(await readBody(req))
    return json(res, 200, await probeRepo(CHECKOUTS, String(gitUrl)))
  }
  if (req.method === 'POST' && url.pathname === '/api/discard-planet') {
    const { gitUrl } = JSON.parse(await readBody(req))
    return json(res, 200, { removed: discardPlanet(CHECKOUTS, String(gitUrl)) })
  }
  if (req.method === 'POST' && url.pathname === '/api/change-origin') {
    const { oldUrl, newUrl } = JSON.parse(await readBody(req))
    return json(res, 200, await changeOrigin(CHECKOUTS, String(oldUrl), String(newUrl)))
  }
  if (req.method === 'POST' && url.pathname === '/api/devserver/start') {
    const v = validateDevStart(CHECKOUTS, JSON.parse(await readBody(req)))
    devServers.start(v.taskId, v)
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/devserver/stop') {
    const { taskId } = JSON.parse(await readBody(req))
    devServers.stop(String(taskId))
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/agent-check') {
    const { harness } = JSON.parse(await readBody(req))
    return json(res, 200, await runner.backend(isHarnessId(harness) ? harness : 'claude').check())
  }
  if (req.method === 'POST' && url.pathname === '/api/agent-sign-in') {
    await signInClaude()
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/runcommand/start') {
    const v = validateRunStart(CHECKOUTS, JSON.parse(await readBody(req)))
    runCommands.start(v.taskId, v)
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/runcommand/stop') {
    const { taskId } = JSON.parse(await readBody(req))
    runCommands.stop(String(taskId))
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/approve') {
    const { id, allow, remember, message, answers } = JSON.parse(await readBody(req))
    const d: Decision = allow ? { allow: true, remember: !!remember, answers: cleanAnswers(answers) } : { allow: false, message: typeof message === 'string' ? message : undefined }
    if (!broker.respond(String(id), d)) return json(res, 409, { error: 'This approval request is no longer pending.' })
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/repo-state') {
    const { cwd, targetBranch, fetchRemotes } = JSON.parse(await readBody(req))
    return json(res, 200, await getRepoState(validateCheckout(CHECKOUTS, cwd), targetBranch, CHECKOUTS, fetchRemotes === true))
  }
  if (req.method === 'POST' && url.pathname === '/api/refresh-planet') {
    const { gitUrl, minutes, upstreamUrl } = JSON.parse(await readBody(req))
    return json(res, 200, { refreshed: await refreshProjectPlanet(CHECKOUTS, String(gitUrl), minutes, typeof upstreamUrl === 'string' ? upstreamUrl : undefined) })
  }
  if (req.method === 'POST' && url.pathname === '/api/remove-checkout') {
    const { cwd, force } = JSON.parse(await readBody(req))
    await removeCheckout(CHECKOUTS, cwd, force === true)
    return void res.writeHead(204).end()
  }
  if (req.method === 'POST' && url.pathname === '/api/repo-stats') {
    const { issuesUrl, ciUrl } = JSON.parse(await readBody(req))
    return json(res, 200, await getRepoStats(issuesUrl, ciUrl, typeof ciUrl === 'string' && ciUrl ? await planetHeadSha(CHECKOUTS, ciUrl) : undefined))
  }
  if (req.method === 'POST' && url.pathname === '/api/commit-ci') {
    const { ciUrl, sha } = JSON.parse(await readBody(req))
    return json(res, 200, await getCommitCi(ciUrl, sha))
  }
  if (req.method === 'POST' && url.pathname === '/api/commits-ci') {
    const { ciUrl, shas } = JSON.parse(await readBody(req))
    return json(res, 200, await getCommitsCi(ciUrl, shas))
  }
  if (req.method === 'POST' && url.pathname === '/api/commits-prs') {
    const { prUrl, shas } = JSON.parse(await readBody(req))
    return json(res, 200, await getCommitsPrs(prUrl, shas))
  }
  if (req.method === 'POST' && url.pathname === '/api/default-branch-ci') {
    const { ciUrl, shas } = JSON.parse(await readBody(req))
    return json(res, 200, (await getDefaultBranchCi(ciUrl, shas)) ?? null)
  }
  if (req.method === 'POST' && url.pathname === '/api/summarize') {
    return json(res, 200, { summary: await summarizeCommand(validateSummarize(JSON.parse(await readBody(req)))) })
  }
  if (req.method === 'POST' && url.pathname === '/api/search') {
    return json(res, 200, { answer: await askAiSearch(validateAiSearch(JSON.parse(await readBody(req)))) })
  }
  if (req.method === 'POST' && url.pathname === '/api/progress') {
    return json(res, 200, { answer: await askProgress(validateProgress(JSON.parse(await readBody(req)))) })
  }
  if (req.method === 'POST' && url.pathname === '/api/interrupt') {
    const { taskId } = JSON.parse(await readBody(req))
    if (!SAFE_ID.test(String(taskId))) throw new Error('Invalid task id')
    return json(res, 200, { interrupted: runner.interrupt(String(taskId)) })
  }
  if (req.method === 'POST' && url.pathname === '/api/ci-runs') {
    return json(res, 200, await listCiRuns(JSON.parse(await readBody(req))))
  }
  if (req.method === 'POST' && url.pathname === '/api/issues') {
    return json(res, 200, await listIssues(JSON.parse(await readBody(req))))
  }
  if (req.method === 'POST' && url.pathname === '/api/pulls/draft-review') {
    return json(res, 200, await createDraftReview(JSON.parse(await readBody(req))))
  }
  if (req.method === 'POST' && url.pathname === '/api/pulls') {
    return json(res, 200, await listPullRequests(JSON.parse(await readBody(req))))
  }
  if (req.method === 'GET' && url.pathname === '/api/gitlab/accounts') {
    return json(res, 200, gitlabAccounts())
  }
  if (req.method === 'POST' && url.pathname === '/api/gitlab/sign-in') {
    return json(res, 200, await startGitLabSignIn(JSON.parse(await readBody(req))))
  }
  if (req.method === 'POST' && url.pathname === '/api/gitlab/sign-out') {
    await gitlabSignOut(JSON.parse(await readBody(req)))
    return void res.writeHead(204).end()
  }
  json(res, 404, { error: 'Not found' })
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => { if (!res.headersSent) json(res, 400, { error: String(e?.message ?? e) }) })
})
server.listen(PORT, '127.0.0.1', () => console.log(`[dev-server] http://127.0.0.1:${PORT}  data: ${DATA_DIR}`))
process.on('SIGINT', () => { runner.killAll(); devServers.killAll(); runCommands.killAll(); killSetups(); broker.stop(); process.exit(0) })
process.on('SIGTERM', () => { runner.killAll(); devServers.killAll(); runCommands.killAll(); killSetups(); broker.stop(); process.exit(0) })
