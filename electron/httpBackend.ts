import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { type ApprovalBroker, cleanAnswers, type Decision } from './approvals'
import { findForkParent, listMyRepos } from './github'
import { type AgentRunner, SAFE_ID, updateCheckout, cloneRepo, cancelClone, listProjectFiles, searchProjectContent, readProjectFile, discardPlanet, changeOrigin, getRepoState, getRepoDiff, refreshProjectPlanet, probeRepo, removeCheckout, repairSatellite, validateCheckout, validateSend, signInClaude } from './agent'
import { checkoutHistory, commitDetail, projectDir, projectHistory } from './history'
import { summarizeCommit } from './commitSummary'
import { listCheckoutFiles, resolveInCheckout, readCheckoutFile, saveAttachment, searchCheckoutContent, writeCheckoutFile } from './files'
import { getCommitCi, getCommitsCi, getCommitsPrs, getDefaultBranchCi, getRepoStats, listCiRuns } from './forge'
import { planetHeadSha } from './planet'
import { setWorkflowCheckoutsRoot } from './workflowConcurrency'
import { listIssues } from './issues'
import { createDraftReview, listPullRequests } from './pulls'
import { gitlabAccounts, gitlabSignOut, startGitLabSignIn } from './gitlabAuth'
import { askAiSearch, validateAiSearch } from './aiSearch'
import { askProgress, validateProgress } from './progress'
import { summarizeCommand, validateSummarize } from './summarize'
import { isHarnessId } from './agentEvents'
import { type DevServerRunner, validateDevStart, validateRunStart } from './devserver'
import { readCacheAnomalies, recordCacheAnomaly, requestRestart, selfStatus, updateSelf } from './dogfood'
import { setupCheckout } from './setup'
import { openFile, openFolder, openTerminal } from './tools'
import type { Participant, StateHub } from './stateHub'
import { sendTelemetry } from './telemetry'
import { type RemoteAuth, SESSION_COOKIE, clearedSessionCookie, readCookie, sameOrigin, sessionCookie } from './remoteAuth'

/**
 * The HTTP face of the app: what a browser talks to instead of Electron's IPC. It serves the dev backend (server/dev-server.ts,
 * behind Vite's /api proxy) and, in remote mode, the Electron app itself (electron/main.ts), which also serves the built page.
 * See server/dev-server.ts for the routes and the security rules.
 */
export interface HttpBackendContext {
  checkouts: string
  /** The state all clients share, and which of them leads (electron/stateHub.ts). */
  hub: StateHub
  /** Told of clone and install progress too, for a window that is not one of this server's HTTP clients. */
  onProgress?: (taskId: string, line: string) => void
  /** Shown in the About box. */
  details: string
  appVersion: string
  /** `npm run dogfood`: the app may pull its own repository (selfDir) and restart (TUSKA_RESTART_FILE). */
  dogfood: boolean
  selfDir: string
  /** Dogfood mode: the file noting replies that did not fit what the app believes about the prompt cache. */
  cacheAnomalyLog?: string
  /** Whether telemetry may go to the built-in endpoint (a packaged app only). */
  telemetryDefault: boolean
  runner: AgentRunner
  broker: ApprovalBroker
  runCommands: DevServerRunner
  devServers: DevServerRunner
  /** Present in remote mode: every /api route but sign-in then needs a session. */
  auth?: RemoteAuth
  /** Without `auth`, only these Host and Origin values are accepted (the page is on this machine). */
  hosts: Set<string>
  origins: Set<string>
  /** If set, other paths are served from this folder (the built page), without a session: it holds the sign-in form. */
  staticDir?: string
}

const MAX_BODY = 64 * 1024 * 1024

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8' }

/** Serves a file of the built page. Never leaves `dir`; an unknown path gets index.html. */
function serveStatic(dir: string, pathname: string, res: http.ServerResponse) {
  let rel: string
  try { rel = decodeURIComponent(pathname) } catch { rel = '/' }
  let file = path.resolve(dir, '.' + path.posix.normalize('/' + rel))
  if (file !== dir && !file.startsWith(dir + path.sep)) file = path.join(dir, 'index.html')
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) file = path.join(dir, 'index.html')
  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
  res.writeHead(200, { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' }).end(fs.readFileSync(file))
}

export function createHttpBackend(ctx: HttpBackendContext) {
  const { checkouts: CHECKOUTS, hub, appVersion: APP_VERSION, dogfood: DOGFOOD, selfDir: SELF_DIR, runner, broker, runCommands, devServers, auth, hosts, origins } = ctx
  setWorkflowCheckoutsRoot(CHECKOUTS)
  const remote = !!auth

  const sseClients = new Set<http.ServerResponse>()
  function broadcast(msg: object) {
    const line = `data: ${JSON.stringify(msg)}\n\n`
    for (const c of sseClients) c.write(line)
  }
  const progress = (taskId: string, line: string) => { broadcast({ kind: 'progress', taskId, line }); ctx.onProgress?.(taskId, line) }
  const running = () => ({ running: runner.runningIds(), devServers: devServers.runningIds(), runs: runCommands.runningIds() })
  const clientId = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : undefined)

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

    const host = req.headers.host
    if (!host || (!remote && !hosts.has(host))) return json(res, 403, { error: 'Bad Host header' })
    if (req.headers.origin && !(remote ? sameOrigin(req.headers.origin, host) : origins.has(req.headers.origin))) return json(res, 403, { error: 'Bad Origin' })
    if (req.headers['x-tuska'] !== '1' && url.pathname !== '/api/events') return json(res, 403, { error: 'Missing client header' })

    const token = readCookie(req.headers.cookie, SESSION_COOKIE)
    const secure = req.headers['x-forwarded-proto'] === 'https' // only changes the cookie's Secure flag, so it need not be trusted
    if (req.method === 'GET' && url.pathname === '/api/auth/status') return json(res, 200, { required: !!auth, authenticated: !auth || auth.isValid(token) })
    if (req.method === 'POST' && url.pathname === '/api/auth/login') {
      if (!auth) return void res.writeHead(204).end()
      let password: unknown
      try { password = JSON.parse(await readBody(req)).password } catch { /* not JSON: counts as a wrong password */ }
      const r = await auth.login(password)
      if (r.ok) return void res.writeHead(204, { 'set-cookie': sessionCookie(r.token, secure) }).end()
      if (r.retryAfterSec) return void res.writeHead(429, { 'content-type': 'application/json', 'retry-after': String(r.retryAfterSec) }).end(JSON.stringify({ error: 'Too many attempts', retryAfterSec: r.retryAfterSec }))
      return json(res, 401, { error: 'Wrong password' })
    }
    if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
      auth?.logout(token)
      return void res.writeHead(204, { 'set-cookie': clearedSessionCookie(secure) }).end()
    }
    if (auth && !auth.isValid(token)) return json(res, 401, { error: 'Sign in required', signIn: true })

    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      res.write(': connected\n\n')
      // Tells the page which agents are really running, so it can tell if it missed events while disconnected.
      // A client that names itself shares the state: it is told of others' changes, and whether it leads. A new leader also
      // gets the list of what is running, to notice anything that ended while nobody was listening.
      const id = clientId(url.searchParams.get('client'))
      const member: Participant = { send: (m) => res.write(`data: ${JSON.stringify((m as { leader?: boolean }).leader ? { ...m, ...running() } : m)}\n\n`) }
      const role = id ? hub.join(id, member) : undefined
      res.write(`data: ${JSON.stringify({ kind: 'hello', ...running(), ...role })}\n\n`)
      sseClients.add(res)
      const ping = setInterval(() => res.write(': ping\n\n'), 20000)
      req.on('close', () => { clearInterval(ping); sseClients.delete(res); if (id) hub.leave(id, member) })
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/info') {
      return json(res, 200, { version: APP_VERSION, details: ctx.details, dogfood: DOGFOOD })
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      const { text, rev, peers } = hub.load(clientId(url.searchParams.get('client')))
      const headers = { 'x-tuska-rev': String(rev), 'x-tuska-peers': String(peers) }
      return text === null ? void res.writeHead(204, headers).end() : void res.writeHead(200, { 'content-type': 'text/plain', ...headers }).end(text)
    }
    if (req.method === 'PUT' && url.pathname === '/api/state') {
      hub.replace(await readBody(req))
      return void res.writeHead(204).end()
    }
    if (req.method === 'POST' && url.pathname === '/api/state/changes') {
      const { client, base, ops, selectedId } = JSON.parse(await readBody(req))
      const id = clientId(client)
      if (!id) throw new Error('Invalid client id')
      return json(res, 200, hub.apply(id, Number(base), ops, typeof selectedId === 'string' ? selectedId : undefined))
    }
    if (req.method === 'POST' && url.pathname === '/api/telemetry') {
      // The dev server (and so dogfood) is for developing Tuska: it never uses the built-in endpoint. A packaged app does.
      return json(res, 200, { sent: await sendTelemetry(JSON.parse(await readBody(req)), APP_VERSION, { useDefault: ctx.telemetryDefault }) })
    }
    if (req.method === 'GET' && url.pathname === '/api/dogfood/status') {
      if (!DOGFOOD) return json(res, 404, { error: 'Dogfood mode is off. Start the app with `npm run dogfood`.' })
      return json(res, 200, await selfStatus(SELF_DIR))
    }
    if (req.method === 'GET' && url.pathname === '/api/dogfood/cache-anomalies') {
      if (!DOGFOOD || !ctx.cacheAnomalyLog) return json(res, 404, { error: 'Dogfood mode is off. Start the app with `npm run dogfood`.' })
      return json(res, 200, readCacheAnomalies(ctx.cacheAnomalyLog))
    }
    if (req.method === 'POST' && url.pathname === '/api/dogfood/cache-anomaly') {
      if (!DOGFOOD || !ctx.cacheAnomalyLog) return json(res, 404, { error: 'Dogfood mode is off. Start the app with `npm run dogfood`.' })
      recordCacheAnomaly(ctx.cacheAnomalyLog, JSON.parse(await readBody(req)))
      return json(res, 200, {})
    }
    if (req.method === 'POST' && url.pathname === '/api/dogfood/update') {
      if (!DOGFOOD) return json(res, 404, { error: 'Dogfood mode is off. Start the app with `npm run dogfood`.' })
      const result = await updateSelf(SELF_DIR)
      requestRestart(process.env.TUSKA_RESTART_FILE, result.needsInstall) // after the pull: a failed pull leaves the running app alone
      return json(res, 200, result)
    }
    if (req.method === 'POST' && url.pathname === '/api/clone') {
      const { taskId, gitUrl, upstreamUrl, skipLargeFiles } = JSON.parse(await readBody(req))
      const dest = await cloneRepo(CHECKOUTS, String(taskId), String(gitUrl), (line) => progress(taskId, line), typeof upstreamUrl === 'string' ? upstreamUrl : undefined, skipLargeFiles === true)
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
      const { taskId, cwd, takenPorts, phase, fastInstall, trusted } = JSON.parse(await readBody(req))
      const dir = validateCheckout(CHECKOUTS, cwd)
      const taken = Array.isArray(takenPorts) ? takenPorts.filter((p: unknown): p is number => Number.isInteger(p)) : []
      return json(res, 200, await setupCheckout(dir, { takenPorts: taken, phase: phase === 'install' || phase === 'port' ? phase : 'all', fastInstall: fastInstall === true, trusted: trusted === true, onProgress: (line) => progress(taskId, line) }))
    }
    if (req.method === 'POST' && url.pathname === '/api/fork-parent') {
      const { gitUrl } = JSON.parse(await readBody(req))
      return json(res, 200, { parent: await findForkParent(String(gitUrl)).catch(() => undefined) })
    }
    if (req.method === 'POST' && url.pathname === '/api/github-repos') {
      return json(res, 200, { repos: await listMyRepos().catch(() => undefined) })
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
    if (req.method === 'POST' && url.pathname === '/api/agent-models') {
      const { harness } = JSON.parse(await readBody(req))
      return json(res, 200, await runner.listModels(isHarnessId(harness) ? harness : 'claude'))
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
    if (req.method === 'POST' && url.pathname === '/api/repo-diff') {
      const { cwd, targetBranch } = JSON.parse(await readBody(req))
      return json(res, 200, await getRepoDiff(validateCheckout(CHECKOUTS, cwd), targetBranch, CHECKOUTS))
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
    if (req.method === 'POST' && url.pathname === '/api/steer') {
      const { taskId, req: message } = validateSend(CHECKOUTS, JSON.parse(await readBody(req)))
      return json(res, 200, { taken: await runner.steer(taskId, message) })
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

  const staticDir = ctx.staticDir && path.resolve(ctx.staticDir)
  const listener = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    if (staticDir && !pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end()
      return serveStatic(staticDir, pathname, res)
    }
    handle(req, res).catch((e) => { if (!res.headersSent) json(res, 400, { error: String(e?.message ?? e) }) })
  }
  return { listener, broadcast }
}
