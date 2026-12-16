import type { AgentEvent } from '../../electron/agentEvents'
import type { GitHubRepo, Platform } from './types'
import { SyncClient, orderedSends } from './sync'

/**
 * Browser platform. If the local dev backend (server/dev-server.ts, via the Vite /api proxy) is
 * reachable it runs agents through it; otherwise it falls back to localStorage with agents disabled.
 */
const STATE_KEY = 'tuska:state'
const HEADERS = { 'x-tuska': '1' }

/**
 * After a dogfood restart Vite is back (and reloads the page) before the backend is, so the first probe can fail.
 * A network error or a 5xx (what the dev proxy returns while the backend is down) is retried for a while instead of
 * being taken as "no backend", which would drop the app into the localStorage fallback with no projects.
 * Any other answer (e.g. the static HTML fallback) is final.
 */
async function probeBackend(): Promise<boolean> {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const r = await fetch('/api/info', { headers: HEADERS })
      if (r.status < 500) return r.ok && (r.headers.get('content-type') ?? '').includes('json')
    } catch { /* not reachable yet */ }
    await new Promise((res) => setTimeout(res, 500))
  }
  return false
}
const backend: Promise<boolean> = probeBackend()

// Every browser (and, in remote mode, the Electron window) shares the server's state: see src/platform/sync.ts. Each page load is
// its own client. Not crypto.randomUUID, which a page reached over plain HTTP on the network does not have.
const clientId = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')
const sync = new SyncClient({
  async load() {
    const res = await fetch(`/api/state?client=${clientId}`, { headers: HEADERS })
    if (!res.ok) throw new Error(`Could not load the state (${res.status})`)
    return { text: res.status === 204 ? null : await res.text(), rev: Number(res.headers.get('x-tuska-rev') ?? 0), peers: Number(res.headers.get('x-tuska-peers') ?? 0) }
  },
  send: (base, ops, selectedId) => api('POST', '/api/state/changes', JSON.stringify({ client: clientId, base, ops, selectedId })),
})
const order = orderedSends()
/** Requests that act on a task: the server, and so the leading client, must have the task as this one does first. */
const ACTIONS = new Set(['/api/send', '/api/clone', '/api/setup', '/api/approve', '/api/interrupt', '/api/steer', '/api/devserver/start', '/api/devserver/stop', '/api/runcommand/start', '/api/runcommand/stop', '/api/remove-checkout', '/api/update-checkout'])

async function api<T = void>(method: string, path: string, body?: string): Promise<T> {
  if (ACTIONS.has(path)) await sync.flush().catch(() => { /* the next save tries again */ })
  const res = await fetch(path, { method, headers: { ...HEADERS, 'content-type': 'application/json' }, body })
  if (!res.ok) {
    const msg = await res.json().then((j) => j.error, () => undefined)
    throw new Error(msg ?? `Request failed (${res.status})`)
  }
  return (res.status === 204 ? undefined : await res.json()) as T
}

const needBackend = async () => {
  if (!(await backend)) throw new Error('Running agents needs the desktop app (Electron) or the dev server (npm run dev).')
}

type Listener<A extends unknown[]> = (...a: A) => void
const agentListeners = new Set<Listener<[string, AgentEvent]>>()
const progressListeners = new Set<Listener<[string, string]>>()
const syncListeners = new Set<Listener<[string[], string[], string[]]>>()
let events: EventSource | undefined
let retry = 0

/**
 * One shared SSE stream fans out to all subscribers. The browser only reconnects by itself after a dropped
 * connection, not after an error response (which is what the dev proxy returns while the backend restarts), so
 * reconnect by hand with a back-off. Each connection starts with a "hello" listing the agents that are really running.
 */
function connectEvents() {
  const es = new EventSource(`/api/events?client=${clientId}`)
  events = es
  es.onopen = () => { retry = 0 }
  es.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.kind === 'agent') agentListeners.forEach((l) => l(msg.taskId, msg.event))
    else if (msg.kind === 'progress') progressListeners.forEach((l) => l(msg.taskId, msg.line))
    else if (msg.kind === 'state' || msg.kind === 'state-reset') void sync.receive(msg).catch(() => {})
    else if (msg.kind === 'hello') onHello(msg)
    else if (msg.kind === 'role') {
      sync.leader = msg.leader
      // Taking over: once the last changes of the client that left are in, check nothing ended while nobody was reading.
      if (msg.leader) setTimeout(() => announceRunning(msg), 2000)
    }
  }
  es.onerror = () => {
    if (es.readyState !== EventSource.CLOSED) return // still retrying by itself
    es.close()
    events = undefined
    setTimeout(ensureEvents, Math.min(10_000, 500 * 2 ** retry++))
  }
}

type Running = { running: string[]; devServers?: string[]; runs?: string[] }
const announceRunning = (msg: Running) => syncListeners.forEach((l) => l(msg.running, msg.devServers ?? [], msg.runs ?? []))

let greeted: () => void
/** Settles when the server has first said which role this client has. */
const firstHello = new Promise<void>((resolve) => { greeted = resolve })
let hellos = 0
/** The state was loaded before the stream was up, so others' changes may have gone by unheard. */
let loadedUnheard = false

function onHello(msg: Running & { leader?: boolean }) {
  sync.leader = msg.leader ?? true
  greeted()
  // After a dropped connection, catch up on others' changes before judging which tasks have lost their agent.
  if (hellos++ || loadedUnheard) void sync.resync().catch(() => {}).then(() => announceRunning(msg))
  else announceRunning(msg)
}

// Leaving the page closes the stream at once, so a reload does not find its old self still there, holding the lead.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => { events?.close(); events = undefined })
  window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload() })
}

function ensureEvents() {
  if (events) return
  backend.then((ok) => { if (ok && !events) connectEvents() })
}

export const webPlatform: Platform = {
  async getAppInfo() {
    if (await backend) {
      const i = await api<{ version: string; details: string; dogfood?: boolean }>('GET', '/api/info')
      return { runtime: 'web', version: i.version, details: i.details, dogfood: i.dogfood }
    }
    return { runtime: 'web', version: '0.1.0', details: navigator.userAgent }
  },
  async dogfoodUpdate() {
    await needBackend()
    return api('POST', '/api/dogfood/update')
  },
  async reportCacheAnomaly(anomaly) {
    await needBackend()
    await api('POST', '/api/dogfood/cache-anomaly', JSON.stringify(anomaly))
  },
  async cacheAnomalies() {
    await needBackend()
    return api('GET', '/api/dogfood/cache-anomalies')
  },
  async dogfoodStatus() {
    await needBackend()
    return api('GET', '/api/dogfood/status')
  },
  async cloneRepo(taskId, gitUrl, upstreamUrl, skipLargeFiles) {
    await needBackend()
    return (await api<{ path: string }>('POST', '/api/clone', JSON.stringify({ taskId, gitUrl, upstreamUrl, skipLargeFiles }))).path
  },
  async updateCheckout(cwd, gitUrl, upstreamUrl) {
    await needBackend()
    return api('POST', '/api/update-checkout', JSON.stringify({ cwd, gitUrl, upstreamUrl }))
  },
  async cancelClone(taskId) {
    await needBackend()
    await api('POST', '/api/clone/cancel', JSON.stringify({ taskId }))
  },
  async setupCheckout(taskId, cwd, takenPorts, phase, fastInstall, trusted) {
    await needBackend()
    return api('POST', '/api/setup', JSON.stringify({ taskId, cwd, takenPorts, phase, fastInstall, trusted }))
  },
  async listGitHubRepos() {
    await needBackend()
    return (await api<{ repos?: GitHubRepo[] }>('POST', '/api/github-repos', '{}')).repos
  },
  async findForkParent(gitUrl) {
    await needBackend()
    return (await api<{ parent?: string }>('POST', '/api/fork-parent', JSON.stringify({ gitUrl }))).parent
  },
  async checkAgent(harness) {
    await needBackend()
    return api('POST', '/api/agent-check', JSON.stringify({ harness }))
  },
  async listModels(harness) {
    await needBackend()
    return api('POST', '/api/agent-models', JSON.stringify({ harness }))
  },
  async signInClaude() {
    await needBackend()
    await api('POST', '/api/agent-sign-in')
  },
  async probeRepo(gitUrl) {
    await needBackend()
    return api('POST', '/api/probe', JSON.stringify({ gitUrl }))
  },
  async discardPlanet(gitUrl) {
    await needBackend()
    return (await api<{ removed: boolean }>('POST', '/api/discard-planet', JSON.stringify({ gitUrl }))).removed
  },
  async changeOrigin(oldUrl, newUrl) {
    await needBackend()
    return api('POST', '/api/change-origin', JSON.stringify({ oldUrl, newUrl }))
  },
  async startDevServer(req) {
    await needBackend()
    await api('POST', '/api/devserver/start', JSON.stringify(req))
  },
  async stopDevServer(taskId) {
    await needBackend()
    await api('POST', '/api/devserver/stop', JSON.stringify({ taskId }))
  },
  async startRunCommand(req) {
    await needBackend()
    await api('POST', '/api/runcommand/start', JSON.stringify(req))
  },
  async stopRunCommand(taskId) {
    await needBackend()
    await api('POST', '/api/runcommand/stop', JSON.stringify({ taskId }))
  },
  async listProjectFiles(gitUrl) {
    await needBackend()
    return (await api<{ files: string[] }>('POST', '/api/project-files', JSON.stringify({ gitUrl }))).files
  },
  async searchProjectContent(req) {
    await needBackend()
    return api('POST', '/api/project-search', JSON.stringify(req))
  },
  async readProjectFile(req) {
    await needBackend()
    return api('POST', '/api/project-file', JSON.stringify(req))
  },
  async listCheckoutFiles(cwd) {
    await needBackend()
    return (await api<{ files: string[] }>('POST', '/api/checkout-files', JSON.stringify({ cwd }))).files
  },
  async getHistory(source) {
    await needBackend()
    return api('POST', '/api/history', JSON.stringify(source))
  },
  async getCommit(req) {
    await needBackend()
    return api('POST', '/api/commit', JSON.stringify(req))
  },
  async summarizeCommit(req) {
    await needBackend()
    return api('POST', '/api/commit-summary', JSON.stringify(req))
  },
  async searchCheckoutContent(req) {
    await needBackend()
    return api('POST', '/api/checkout-search', JSON.stringify(req))
  },
  async readCheckoutFile(req) {
    await needBackend()
    return api('POST', '/api/checkout-file', JSON.stringify(req))
  },
  async attachFile(req) {
    await needBackend()
    return api('POST', '/api/attach', JSON.stringify(req))
  },
  async writeCheckoutFile(req) {
    await needBackend()
    return api('POST', '/api/checkout-file-write', JSON.stringify(req))
  },
  async getRepoState(cwd, targetBranch, fetchRemotes) {
    await needBackend()
    return api('POST', '/api/repo-state', JSON.stringify({ cwd, targetBranch, fetchRemotes }))
  },
  async getRepoDiff(cwd, targetBranch) {
    await needBackend()
    return api('POST', '/api/repo-diff', JSON.stringify({ cwd, targetBranch }))
  },
  async refreshPlanet(gitUrl, minutes, upstreamUrl) {
    await needBackend()
    return (await api<{ refreshed: boolean }>('POST', '/api/refresh-planet', JSON.stringify({ gitUrl, minutes, upstreamUrl }))).refreshed
  },
  async removeCheckout(cwd, force) {
    await needBackend()
    await api('POST', '/api/remove-checkout', JSON.stringify({ cwd, force }))
  },
  async getRepoStats(req) {
    await needBackend()
    return api('POST', '/api/repo-stats', JSON.stringify(req))
  },
  async getCommitCi(req) {
    await needBackend()
    return api('POST', '/api/commit-ci', JSON.stringify(req))
  },
  async getCommitsCi(req) {
    await needBackend()
    return api('POST', '/api/commits-ci', JSON.stringify(req))
  },
  async getCommitsPrs(req) {
    await needBackend()
    return api('POST', '/api/commits-prs', JSON.stringify(req))
  },
  async getDefaultBranchCi(req) {
    await needBackend()
    return (await api('POST', '/api/default-branch-ci', JSON.stringify(req))) ?? undefined
  },
  async openCheckoutFile(req) {
    await needBackend()
    await api('POST', '/api/open-file', JSON.stringify(req))
  },
  async openFolder(cwd) {
    await needBackend()
    await api('POST', '/api/open-folder', JSON.stringify({ cwd }))
  },
  async openTerminal(cwd, command) {
    await needBackend()
    await api('POST', '/api/open-terminal', JSON.stringify({ cwd, command }))
  },
  async listCiRuns(req) {
    await needBackend()
    return api('POST', '/api/ci-runs', JSON.stringify(req))
  },
  async listIssues(req) {
    await needBackend()
    return api('POST', '/api/issues', JSON.stringify(req))
  },
  async createDraftReview(req) {
    await needBackend()
    return api('POST', '/api/pulls/draft-review', JSON.stringify(req))
  },
  async listPullRequests(req) {
    await needBackend()
    return api('POST', '/api/pulls', JSON.stringify(req))
  },
  async gitlabAccounts() {
    await needBackend()
    return api('GET', '/api/gitlab/accounts')
  },
  async gitlabSignIn(req) {
    await needBackend()
    return api('POST', '/api/gitlab/sign-in', JSON.stringify(req))
  },
  async gitlabSignOut(req) {
    await needBackend()
    await api('POST', '/api/gitlab/sign-out', JSON.stringify(req))
  },
  async askAiSearch(req) {
    await needBackend()
    return api('POST', '/api/search', JSON.stringify(req))
  },
  async askProgress(req) {
    await needBackend()
    return api('POST', '/api/progress', JSON.stringify(req))
  },
  async steerAgent(req) {
    await needBackend()
    return order.interrupt(req.taskId, async () => (await api<{ taken: boolean }>('POST', '/api/steer', JSON.stringify(req))).taken)
  },
  async interruptAgent(taskId) {
    await needBackend()
    return order.interrupt(taskId, async () => (await api<{ interrupted: boolean }>('POST', '/api/interrupt', JSON.stringify({ taskId }))).interrupted)
  },
  async summarizeCommand(req) {
    await needBackend()
    return api('POST', '/api/summarize', JSON.stringify(req))
  },
  async respondApproval(id, decision) {
    await needBackend()
    await api('POST', '/api/approve', JSON.stringify({ id, ...decision }))
  },
  async sendPrompt(req) {
    // Noted before anything is awaited, so that an interrupt pressed straight away finds it.
    await order.send(req.taskId, async () => { await needBackend(); await api('POST', '/api/send', JSON.stringify(req)) })
  },
  async sendTelemetry(report) {
    if (!(await backend)) return false // the browser build has no host to send from, and its page may not contact other sites
    return (await api<{ sent: boolean }>('POST', '/api/telemetry', JSON.stringify(report))).sent
  },
  async loadState() {
    if (!(await backend)) return localStorage.getItem(STATE_KEY)
    ensureEvents()
    await Promise.race([firstHello, new Promise((res) => setTimeout(res, 5000))])
    loadedUnheard = !hellos
    return sync.load()
  },
  async saveState(json) {
    if (!(await backend)) return localStorage.setItem(STATE_KEY, json)
    await sync.save(json)
  },
  shared: {
    connect: (source, apply) => sync.connect(source, apply),
    isLeader: () => sync.leader,
    peers: () => sync.peers,
  },
  onCloneProgress(cb) {
    progressListeners.add(cb)
    ensureEvents()
    return () => progressListeners.delete(cb)
  },
  onAgentsSync(cb) {
    syncListeners.add(cb)
    ensureEvents()
    return () => syncListeners.delete(cb)
  },
  onAgentEvent(cb) {
    agentListeners.add(cb)
    ensureEvents()
    return () => agentListeners.delete(cb)
  },
}
