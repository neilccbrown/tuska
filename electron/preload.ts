import { contextBridge, ipcRenderer } from 'electron'

// Keep this surface small and explicit; src/platform/electron.ts consumes it.
contextBridge.exposeInMainWorld('electronAPI', {
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  checkForUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  checkAgent: (harness?: string) => ipcRenderer.invoke('agent:check', harness),
  signInClaude: () => ipcRenderer.invoke('agent:sign-in'),
  listModels: (harness: string) => ipcRenderer.invoke('agent:models', harness),
  probeUsage: (harness?: string) => ipcRenderer.invoke('agent:usage', harness),
  cloneRepo: (taskId: string, gitUrl: string, upstreamUrl?: string, skipLargeFiles?: boolean) => ipcRenderer.invoke('repo:clone', taskId, gitUrl, upstreamUrl, skipLargeFiles),
  updateCheckout: (cwd: string, gitUrl: string, upstreamUrl?: string) => ipcRenderer.invoke('repo:update', cwd, gitUrl, upstreamUrl),
  cancelClone: (taskId: string) => ipcRenderer.invoke('repo:cancel-clone', taskId),
  listProjectFiles: (gitUrl: string) => ipcRenderer.invoke('repo:files', gitUrl),
  searchProjectContent: (req: unknown) => ipcRenderer.invoke('repo:search', req),
  readProjectFile: (req: unknown) => ipcRenderer.invoke('repo:file', req),
  listCheckoutFiles: (cwd: string) => ipcRenderer.invoke('checkout:files', cwd),
  getHistory: (req: unknown) => ipcRenderer.invoke('history:list', req),
  getCommit: (req: unknown) => ipcRenderer.invoke('history:commit', req),
  summarizeCommit: (req: unknown) => ipcRenderer.invoke('history:summary', req),
  searchCheckoutContent: (req: unknown) => ipcRenderer.invoke('checkout:search', req),
  readCheckoutFile: (req: unknown) => ipcRenderer.invoke('checkout:read', req),
  writeCheckoutFile: (req: unknown) => ipcRenderer.invoke('checkout:write', req),
  attachFile: (req: unknown) => ipcRenderer.invoke('checkout:attach', req),
  sendPrompt: (req: unknown) => ipcRenderer.invoke('agent:send', req),
  setupCheckout: (taskId: string, cwd: string, takenPorts: number[], phase?: string, fastInstall?: boolean, trusted?: boolean) => ipcRenderer.invoke('repo:setup', taskId, cwd, takenPorts, phase, fastInstall, trusted),
  listGitHubRepos: () => ipcRenderer.invoke('repo:github-repos'),
  findForkParent:(gitUrl: string) => ipcRenderer.invoke('repo:fork-parent', gitUrl),
  probeRepo: (gitUrl: string) => ipcRenderer.invoke('repo:probe', gitUrl),
  discardPlanet: (gitUrl: string) => ipcRenderer.invoke('repo:discard-planet', gitUrl),
  changeOrigin: (oldUrl: string, newUrl: string) => ipcRenderer.invoke('repo:change-origin', oldUrl, newUrl),
  startDevServer: (req: unknown) => ipcRenderer.invoke('devserver:start', req),
  stopDevServer: (taskId: string) => ipcRenderer.invoke('devserver:stop', taskId),
  startRunCommand: (req: unknown) => ipcRenderer.invoke('runcommand:start', req),
  stopRunCommand: (taskId: string) => ipcRenderer.invoke('runcommand:stop', taskId),
  respondApproval: (id: string, decision: unknown) => ipcRenderer.invoke('agent:approve', id, decision),
  getRepoDiff: (cwd: string, targetBranch?: string) => ipcRenderer.invoke('repo:diff', cwd, targetBranch),
  getRepoState: (cwd: string, targetBranch?: string, fetchRemotes?: boolean) => ipcRenderer.invoke('repo:state', cwd, targetBranch, fetchRemotes),
  refreshPlanet: (gitUrl: string, minutes: number, upstreamUrl?: string) => ipcRenderer.invoke('repo:refresh-planet', gitUrl, minutes, upstreamUrl),
  removeCheckout: (cwd: string, force?: boolean) => ipcRenderer.invoke('repo:remove', cwd, force),
  getRepoStats: (req: unknown) => ipcRenderer.invoke('repo:stats', req),
  getCommitCi: (req: unknown) => ipcRenderer.invoke('repo:commit-ci', req),
  getCommitsCi: (req: unknown) => ipcRenderer.invoke('repo:commits-ci', req),
  getCommitsPrs: (req: unknown) => ipcRenderer.invoke('repo:commits-prs', req),
  getDefaultBranchCi: (req: unknown) => ipcRenderer.invoke('repo:default-branch-ci', req),
  summarizeCommand: (req: unknown) => ipcRenderer.invoke('agent:summarize', req),
  askProgress: (req: unknown) => ipcRenderer.invoke('agent:progress', req),
  askAiSearch: (req: unknown) => ipcRenderer.invoke('agent:search', req),
  steerAgent: (req: unknown) => ipcRenderer.invoke('agent:steer', req),
  interruptAgent: (taskId: string) => ipcRenderer.invoke('agent:interrupt', taskId),
  openCheckoutFile: (req: unknown) => ipcRenderer.invoke('checkout:open-file', req),
  openFolder: (cwd: string) => ipcRenderer.invoke('checkout:open-folder', cwd),
  openTerminal: (cwd: string, command?: string) => ipcRenderer.invoke('checkout:open-terminal', cwd, command),
  listIssues: (req: unknown) => ipcRenderer.invoke('issues:list', req),
  listPullRequests: (req: unknown) => ipcRenderer.invoke('pulls:list', req),
  createDraftReview: (req: unknown) => ipcRenderer.invoke('pulls:draft-review', req),
  gitlabAccounts: () => ipcRenderer.invoke('gitlab:accounts'),
  gitlabSignIn: (req: unknown) => ipcRenderer.invoke('gitlab:sign-in', req),
  gitlabSignOut: (req: unknown) => ipcRenderer.invoke('gitlab:sign-out', req),
  listCiRuns: (req: unknown) => ipcRenderer.invoke('repo:ci-runs', req),
  reportBusyAgents: (n: number) => ipcRenderer.invoke('app:busy-agents', n),
  sendTelemetry: (report: unknown) => ipcRenderer.invoke('telemetry:send', report),
  loadState: () => ipcRenderer.invoke('state:load'),
  syncJoin: () => ipcRenderer.invoke('sync:join'),
  syncLoad: () => ipcRenderer.invoke('sync:load'),
  syncChanges: (base: number, ops: unknown[], selectedId?: string) => ipcRenderer.invoke('sync:changes', base, ops, selectedId),
  onSyncMessage: (cb: (msg: unknown) => void) => {
    const listener = (_e: unknown, msg: unknown) => cb(msg)
    ipcRenderer.on('sync:message', listener)
    return () => ipcRenderer.removeListener('sync:message', listener)
  },
  saveState: (text: string) => ipcRenderer.invoke('state:save', text),
  onCloneProgress: (cb: (msg: { taskId: string; line: string }) => void) => {
    const handler = (_: unknown, msg: { taskId: string; line: string }) => cb(msg)
    ipcRenderer.on('repo:progress', handler)
    return () => ipcRenderer.removeListener('repo:progress', handler)
  },
  onAgentEvent: (cb: (msg: { taskId: string; event: unknown }) => void) => {
    const handler = (_: unknown, msg: { taskId: string; event: unknown }) => cb(msg)
    ipcRenderer.on('agent:event', handler)
    return () => ipcRenderer.removeListener('agent:event', handler)
  },
})
