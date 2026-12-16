import { SyncClient, orderedSends, type SyncMessage } from './sync'
import type { Op } from '../../electron/stateOps'
import type { AgentEvent, AgentModel, HarnessId } from '../../electron/agentEvents'
import type { ClientReport } from '../../electron/telemetrySchema'
import type { CiRunList, CommitCi, CommitPr, DefaultBranchCi, ContentSearchRequest, ContentSearchResult, CommitDetail, GitLabAccounts, History, HistorySource, FileRead, FileWriteResult, ProjectDetection, GitHubRepo, IssueList, IssueQuery, PullRequestList, DraftReviewRequest, DraftReviewResult, Platform, RepoDiffFile, RepoState, RepoStats, SendPromptRequest, SetupResult, SetupPhase } from './types'

interface ElectronAPI {
  checkAgent(harness?: HarnessId): Promise<{ ok: true } | { ok: false; problem: 'missing' | 'signed-out' }>
  signInClaude(): Promise<void>
  probeUsage(harness?: HarnessId): Promise<AgentEvent[]>
  listModels(harness: HarnessId): Promise<AgentModel[]>
  checkForUpdate(): Promise<{ version: string; url: string } | null>
  getAppInfo(): Promise<{ version: string; electron: string; platform: string; checkoutsRoot: string }>
  cloneRepo(taskId: string, gitUrl: string, upstreamUrl?: string, skipLargeFiles?: boolean): Promise<string>
  updateCheckout(cwd: string, gitUrl: string, upstreamUrl?: string): Promise<{ changed: boolean }>
  cancelClone(taskId: string): Promise<void>
  respondApproval(id: string, decision: { allow: boolean; remember?: boolean; message?: string; answers?: Record<string, string> }): Promise<void>
  setupCheckout(taskId: string, cwd: string, takenPorts: number[], phase?: SetupPhase, fastInstall?: boolean, trusted?: boolean): Promise<SetupResult>
  listGitHubRepos(): Promise<GitHubRepo[] | undefined>
  findForkParent(gitUrl: string): Promise<string | undefined>
  probeRepo(gitUrl: string): Promise<ProjectDetection & { planetCreated: boolean }>
  discardPlanet(gitUrl: string): Promise<boolean>
  changeOrigin(oldUrl: string, newUrl: string): Promise<{ ok: true; updated: number } | { ok: false; reason: 'unrelated' | 'unverifiable' }>
  startDevServer(req: { taskId: string; cwd: string; port: number; command: string }): Promise<void>
  stopDevServer(taskId: string): Promise<void>
  startRunCommand(req: { taskId: string; cwd: string; command: string }): Promise<void>
  stopRunCommand(taskId: string): Promise<void>
  getRepoState(cwd: string, targetBranch?: string, fetchRemotes?: boolean): Promise<RepoState>
  getRepoDiff(cwd: string, targetBranch?: string): Promise<RepoDiffFile[]>
  refreshPlanet(gitUrl: string, minutes: number, upstreamUrl?: string): Promise<boolean>
  removeCheckout(cwd: string, force?: boolean): Promise<void>
  getRepoStats(req: { issuesUrl?: string; ciUrl?: string }): Promise<RepoStats>
  getCommitCi(req: { ciUrl?: string; sha: string }): Promise<CommitCi>
  getCommitsCi(req: { ciUrl?: string; shas: string[] }): Promise<Record<string, CommitCi>>
  getCommitsPrs(req: { prUrl?: string; shas: string[] }): Promise<Record<string, CommitPr | null>>
  getDefaultBranchCi(req: { ciUrl?: string; shas: string[] }): Promise<DefaultBranchCi | undefined>
  openCheckoutFile(req: { cwd: string; path: string }): Promise<void>
  openFolder(cwd: string): Promise<void>
  openTerminal(cwd: string, command?: string): Promise<void>
  listCiRuns(req: { ciUrl: string; page?: number }): Promise<CiRunList>
  listIssues(req: IssueQuery): Promise<IssueList>
  listPullRequests(req: IssueQuery): Promise<PullRequestList>
  createDraftReview(req: DraftReviewRequest): Promise<DraftReviewResult>
  gitlabAccounts(): Promise<GitLabAccounts>
  gitlabSignIn(req: { url: string; clientId?: string }): Promise<{ authorizeUrl: string }>
  gitlabSignOut(req: { base: string }): Promise<void>
  askProgress(req: { context: string; elapsedSeconds: number; harness: string }): Promise<{ answer: string }>
  askAiSearch(req: { query: string; digest: string; harness: string }): Promise<{ answer: string }>
  steerAgent(req: SendPromptRequest): Promise<boolean>
  interruptAgent(taskId: string): Promise<boolean>
  summarizeCommand(req: { command: string; description?: string; output?: string; failed?: boolean; harness: string }): Promise<{ summary: string }>
  listProjectFiles(gitUrl: string): Promise<string[]>
  searchProjectContent(req: ContentSearchRequest): Promise<ContentSearchResult>
  readProjectFile(req: { gitUrl: string; path: string }): Promise<FileRead>
  listCheckoutFiles(cwd: string): Promise<string[]>
  getHistory(source: HistorySource): Promise<History>
  getCommit(req: HistorySource & { sha: string }): Promise<CommitDetail>
  summarizeCommit(req: HistorySource & { sha: string; harness: string }): Promise<{ summary: string }>
  searchCheckoutContent(req: { cwd: string; query: string; matchCase: boolean }): Promise<ContentSearchResult>
  readCheckoutFile(req: { cwd: string; path: string }): Promise<FileRead>
  writeCheckoutFile(req: { cwd: string; path: string; text: string; baseVersion: string; force?: boolean }): Promise<FileWriteResult>
  attachFile(req: { cwd: string; name: string; data: string }): Promise<{ path: string; name: string; size: number }>
  sendPrompt(req: SendPromptRequest): Promise<void>
  sendTelemetry(report: ClientReport): Promise<boolean>
  loadState(): Promise<string | null>
  /** Null unless the app is in remote mode, where the window shares its state with browsers. */
  syncJoin(): Promise<{ leader: boolean; peers: number } | null>
  syncLoad(): Promise<{ text: string | null; rev: number; peers: number }>
  syncChanges(base: number, ops: Op[], selectedId?: string): Promise<{ rev: number; state?: string }>
  onSyncMessage(cb: (msg: SyncMessage | { kind: 'role'; leader: boolean }) => void): () => void
  saveState(json: string): Promise<void>
  reportBusyAgents(n: number): Promise<void>
  onCloneProgress(cb: (msg: { taskId: string; line: string }) => void): () => void
  onAgentEvent(cb: (msg: { taskId: string; event: AgentEvent }) => void): () => void
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI
  }
}

export function createElectronPlatform(api: ElectronAPI): Platform {
  const sync = new SyncClient({ load: () => api.syncLoad(), send: (base, ops, selectedId) => api.syncChanges(base, ops, selectedId) })
  const order = orderedSends()
  let sharing = false
  /** Sends the state first, so that browsers have the task as the window does before anything happens to it. */
  const after = <T>(act: () => Promise<T>): Promise<T> => (sharing ? sync.flush().catch(() => {}).then(act) : act())
  const platform: Platform = {
    async getAppInfo() {
      const i = await api.getAppInfo()
      return { runtime: 'electron', version: i.version, details: `Electron ${i.electron} on ${i.platform}` }
    },
    checkForUpdate: () => api.checkForUpdate(),
    checkAgent: (harness) => api.checkAgent(harness),
    signInClaude: () => api.signInClaude(),
    probeUsage: (harness) => api.probeUsage(harness),
    listModels: (harness) => api.listModels(harness),
    cloneRepo: (taskId, gitUrl, upstreamUrl, skipLargeFiles) => after(() => api.cloneRepo(taskId, gitUrl, upstreamUrl, skipLargeFiles)),
    updateCheckout: (cwd, gitUrl, upstreamUrl) => after(() => api.updateCheckout(cwd, gitUrl, upstreamUrl)),
    cancelClone: (taskId) => api.cancelClone(taskId),
    respondApproval: (id, decision) => after(() => api.respondApproval(id, decision)),
    setupCheckout: (taskId, cwd, takenPorts, phase, fastInstall, trusted) => after(() => api.setupCheckout(taskId, cwd, takenPorts, phase, fastInstall, trusted)),
    listGitHubRepos: () => api.listGitHubRepos(),
    findForkParent: (gitUrl) => api.findForkParent(gitUrl),
    probeRepo: (gitUrl) => api.probeRepo(gitUrl),
    discardPlanet: (gitUrl) => api.discardPlanet(gitUrl),
    changeOrigin: (oldUrl, newUrl) => api.changeOrigin(oldUrl, newUrl),
    startDevServer: (req) => after(() => api.startDevServer(req)),
    stopDevServer: (taskId) => api.stopDevServer(taskId),
    startRunCommand: (req) => after(() => api.startRunCommand(req)),
    stopRunCommand: (taskId) => api.stopRunCommand(taskId),
    getRepoState: (cwd, targetBranch, fetchRemotes) => api.getRepoState(cwd, targetBranch, fetchRemotes),
    getRepoDiff: (cwd, targetBranch) => api.getRepoDiff(cwd, targetBranch),
    refreshPlanet: (gitUrl, minutes, upstreamUrl) => api.refreshPlanet(gitUrl, minutes, upstreamUrl),
    removeCheckout: (cwd, force) => after(() => api.removeCheckout(cwd, force)),
    getRepoStats: (req) => api.getRepoStats(req),
    getCommitCi: (req) => api.getCommitCi(req),
    getCommitsCi: (req) => api.getCommitsCi(req),
    getCommitsPrs: (req) => api.getCommitsPrs(req),
    getDefaultBranchCi: (req) => api.getDefaultBranchCi(req),
    openCheckoutFile: (req) => api.openCheckoutFile(req),
    openFolder: (cwd) => api.openFolder(cwd),
    openTerminal: (cwd, command) => api.openTerminal(cwd, command),
    listCiRuns: (req) => api.listCiRuns(req),
    listIssues: (req) => api.listIssues(req),
    listPullRequests: (req) => api.listPullRequests(req),
    createDraftReview: (req) => api.createDraftReview(req),
    gitlabAccounts: () => api.gitlabAccounts(),
    gitlabSignIn: (req) => api.gitlabSignIn(req),
    gitlabSignOut: (req) => api.gitlabSignOut(req),
    askProgress: (req) => api.askProgress(req),
    askAiSearch: (req) => api.askAiSearch(req),
    // Behind the prompt it adds to, and after the state, like an interrupt.
    steerAgent: (req) => order.interrupt(req.taskId, () => after(() => api.steerAgent(req))),
    interruptAgent: (taskId) => order.interrupt(taskId, () => after(() => api.interruptAgent(taskId))),
    summarizeCommand: (req) => api.summarizeCommand(req),
    listProjectFiles: (gitUrl) => api.listProjectFiles(gitUrl),
    searchProjectContent: (req) => api.searchProjectContent(req),
    readProjectFile: (req) => api.readProjectFile(req),
    listCheckoutFiles: (cwd) => api.listCheckoutFiles(cwd),
    getHistory: (source) => api.getHistory(source),
    getCommit: (req) => api.getCommit(req),
    summarizeCommit: (req) => api.summarizeCommit(req),
    searchCheckoutContent: (req) => api.searchCheckoutContent(req),
    readCheckoutFile: (req) => api.readCheckoutFile(req),
    writeCheckoutFile: (req) => api.writeCheckoutFile(req),
    attachFile: (req) => api.attachFile(req),
    sendPrompt: (req) => order.send(req.taskId, () => after(() => api.sendPrompt(req))),
    sendTelemetry: (report) => api.sendTelemetry(report),
    async loadState() {
      const role = await api.syncJoin?.()
      if (!role) return api.loadState()
      sharing = true
      sync.leader = role.leader
      api.onSyncMessage((msg) => { if (msg.kind === 'role') sync.leader = msg.leader; else void sync.receive(msg).catch(() => {}) })
      // Only now: the store takes a platform with `shared` to be one that may have others.
      platform.shared = { connect: (source, apply) => sync.connect(source, apply), isLeader: () => sync.leader, peers: () => sync.peers }
      return sync.load()
    },
    saveState: (json) => (sharing ? sync.save(json) : api.saveState(json)),
    reportBusyAgents: (n) => api.reportBusyAgents(n),
    onCloneProgress: (cb) => api.onCloneProgress((m) => cb(m.taskId, m.line)),
    onAgentEvent: (cb) => api.onAgentEvent((m) => cb(m.taskId, m.event)),
  }
  return platform
}
