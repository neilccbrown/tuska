import { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell, type IpcMainInvokeEvent } from 'electron'
import http from 'node:http'
import path from 'node:path'
import { isTrustedSender } from './ipcguard'
import { ApprovalBroker, cleanAnswers, type Decision } from './approvals'
import { isHarnessId } from './agentEvents'
import { findForkParent, listMyRepos } from './github'
import { AgentRunner, SAFE_ID, updateCheckout, cloneRepo, cancelClone, listProjectFiles, searchProjectContent, readProjectFile, discardPlanet, changeOrigin, probeRepo, getRepoState, getRepoDiff, refreshProjectPlanet, removeCheckout, repairSatellite, validateCheckout, validateSend, signInClaude } from './agent'
import { checkoutHistory, commitDetail, projectDir, projectHistory } from './history'
import { summarizeCommit } from './commitSummary'
import { listCheckoutFiles, resolveInCheckout, readCheckoutFile, saveAttachment, searchCheckoutContent, writeCheckoutFile } from './files'
import { getCommitCi, getCommitsCi, getCommitsPrs, getDefaultBranchCi, getRepoStats, listCiRuns } from './forge'
import { configureGitLabAuth, gitlabAccounts, gitlabSignOut, startGitLabSignIn } from './gitlabAuth'
import { planetHeadSha } from './planet'
import { setWorkflowCheckoutsRoot } from './workflowConcurrency'
import { listIssues } from './issues'
import { createDraftReview, listPullRequests } from './pulls'
import { DevServerRunner, validateDevStart, validateRunStart } from './devserver'
import { reopenAtSignIn } from './loginItem'
import { finishStopping, hasStragglers, killSetups, setupCheckout, setWatchdogPath } from './setup'
import { loadState, saveState } from './state'
import { checkForUpdate } from './updates'
import { sendTelemetry } from './telemetry'
import { askAiSearch, validateAiSearch } from './aiSearch'
import { askProgress, validateProgress } from './progress'
import { summarizeCommand, validateSummarize } from './summarize'
import { openFile, openFolder, openTerminal } from './tools'
import { allowDeleteRoot, setAuditLog } from './safeRm'
import { createHttpBackend } from './httpBackend'
import { RemoteAuth, remoteSettings } from './remoteAuth'
import { StateHub, type Participant } from './stateHub'
import type { Op } from './stateOps'

// Checkouts live under the per-user app data dir (survives reboots, safe to delete wholesale):
//   macOS: ~/Library/Application Support/tuska/checkouts
allowDeleteRoot(app.getPath('userData'))
setAuditLog(path.join(app.getPath('userData'), 'audit.log'))
const stateFile = () => path.join(app.getPath('userData'), 'state.json')
const checkoutsRoot = () => path.join(app.getPath('userData'), 'checkouts')
setWorkflowCheckoutsRoot(checkoutsRoot())
// GitLab sign-ins are sealed with the OS keychain (Keychain, DPAPI, libsecret) when there is one.
configureGitLabAuth({
  file: path.join(app.getPath('userData'), 'gitlab-auth.json'),
  box: {
    available: () => safeStorage.isEncryptionAvailable(),
    seal: (text) => safeStorage.encryptString(text).toString('base64'),
    open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
  },
})

/** Set in remote mode, when the window shares the state with browsers (electron/stateHub.ts). */
let hub: StateHub | undefined
const joined = new Map<number, Participant>()
/** Clone and install progress, to every window. */
const emitProgress = (taskId: string, line: string) => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('repo:progress', { taskId, line })
}

/** Set when the app is also being served to browsers on other machines (remote mode): they get the agents' events too. */
let lanBroadcast: ((msg: object) => void) | undefined
const emitAgentEvent = (taskId: string, event: unknown) => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('agent:event', { taskId, event })
  lanBroadcast?.({ kind: 'agent', taskId, event })
}
const broker = new ApprovalBroker((r) => emitAgentEvent(r.taskId, { type: 'approval_request', ...r }), (taskId, action) => emitAgentEvent(taskId, { type: 'ui_request', action }))
// The guard is loaded by plain `node` processes the agent starts, which cannot read inside app.asar, so a packaged build
// unpacks it (asarUnpack in electron-builder.yml) and we point at the unpacked copy.
const portGuardPath = path.join(__dirname, 'port-guard.cjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
setWatchdogPath(path.join(__dirname, 'watchdog.cjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'))
const runner = new AgentRunner(emitAgentEvent, broker, { portGuardPath })

const devServers = new DevServerRunner(emitAgentEvent, { portGuardPath })
const runCommands = new DevServerRunner(emitAgentEvent, { kind: 'run' })

const devServerUrl = process.env.VITE_DEV_SERVER_URL
const appIndexPath = path.resolve(__dirname, '../dist/index.html')

// Every handler below can run agents and shell commands, so each call is checked to come from our own page's top-level
// frame (not an iframe, and not a page the window was somehow navigated to). Anything else is refused.
function handle(channel: string, listener: (e: IpcMainInvokeEvent, ...args: any[]) => unknown) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!isTrustedSender(e, appIndexPath, devServerUrl)) throw new Error(`Refused ${channel}: not called from the app's own page`)
    return listener(e, ...args)
  })
}

// The renderer tells us how many agents are mid-turn, so quitting (which kills them) can ask first.
let busyAgents = 0
let quitApproved = false

/** True if it is fine to quit now: nothing is running, or the user chose to quit anyway. */
function confirmQuit(parent?: BrowserWindow): boolean {
  if (quitApproved || busyAgents <= 0) return true
  const n = busyAgents
  const opts = {
    type: 'warning' as const,
    buttons: ['Cancel', 'Quit anyway'],
    defaultId: 0,
    cancelId: 0,
    message: `${n === 1 ? 'An agent is' : `${n} agents are`} still working.`,
    detail: `Quitting will stop ${n === 1 ? 'it' : 'them'}. You can resume ${n === 1 ? 'its' : 'their'} session afterwards, but the current turn will be lost.`,
  }
  const choice = parent && !parent.isDestroyed() ? dialog.showMessageBoxSync(parent, opts) : dialog.showMessageBoxSync(opts)
  quitApproved = choice === 1
  return quitApproved
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    // On Windows and Linux the menu bar stays hidden until Alt is pressed. Ignored on macOS, where the menu bar is global.
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  // Links in rendered content open in the system browser; the app window never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault()
  })

  // A crashed page would otherwise stay blank until the user quits. The agents belong to this process and carry on, and the
  // interface asks for the state again on load. Not in a loop: a page that keeps crashing is left alone after a few tries.
  const crashes: number[] = []
  win.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit' || win.isDestroyed()) return
    const now = Date.now()
    crashes.push(now)
    while (crashes.length && now - crashes[0] > 60_000) crashes.shift()
    if (crashes.length <= 3) win.webContents.reload()
  })

  // On Windows, after a stall the title bar recovers but the taskbar button can stay "(Not Responding)". Removing and
  // re-adding the button makes the shell re-query the window's state.
  if (process.platform === 'win32') {
    win.on('responsive', () => {
      if (win.isDestroyed()) return
      setTimeout(() => {
        if (win.isDestroyed()) return
        win.setSkipTaskbar(true)
        win.setSkipTaskbar(false)
      }, 250)
    })
  }

  // Developer tools (the browser-style HTML inspector). Always reachable with F12 or
  // Cmd/Ctrl+Shift+I, even in a packaged build with no menu. Set TUSKA_DEVTOOLS=1 to open at launch.
  win.webContents.on('before-input-event', (event, input) => {
    const toggle = input.key === 'F12' || (input.key.toLowerCase() === 'i' && input.shift && (input.meta || input.control))
    if (input.type === 'keyDown' && toggle) {
      win.webContents.toggleDevTools()
      event.preventDefault()
    }
  })
  if (process.env.TUSKA_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' })

  // Closing the last window quits the app on Windows and Linux (on macOS the agents carry on without a window).
  win.on('close', (e) => {
    if (process.platform !== 'darwin' && !confirmQuit(win)) e.preventDefault()
  })

  if (devServerUrl) win.loadURL(devServerUrl)
  else win.loadFile(appIndexPath)
}

// Native capabilities are exposed to the renderer only via these handlers.
handle('app:info', () => ({
  version: app.getVersion(),
  electron: process.versions.electron,
  platform: process.platform,
  checkoutsRoot: checkoutsRoot(),
}))

// The first check after launch always asks GitHub (the once-a-day cache could otherwise hide a release made minutes
// ago); later ones, from the renderer's hourly timer, use the cache.
let updateCheckedThisLaunch = false
handle('app:checkUpdate', () => {
  const force = !updateCheckedThisLaunch
  updateCheckedThisLaunch = true
  return checkForUpdate(path.join(app.getPath('userData'), 'update-check.json'), app.getVersion(), Date.now(), undefined, force)
})

handle('agent:check', (_e, harness?: unknown) => runner.backend(isHarnessId(harness) ? harness : 'claude').check())

handle('agent:sign-in', () => signInClaude())

handle('agent:models', (_e, harness: unknown) => (isHarnessId(harness) ? runner.listModels(harness) : []))
handle('agent:usage', (_e, harness?: unknown) => runner.probeUsage(isHarnessId(harness) ? harness : undefined))

handle('repo:clone', async (_e, taskId: string, gitUrl: string, upstreamUrl?: string, skipLargeFiles?: boolean) => {
  const dest = await cloneRepo(checkoutsRoot(), String(taskId), String(gitUrl), (line) => {
    emitProgress(taskId, line)
    lanBroadcast?.({ kind: 'progress', taskId, line })
  }, typeof upstreamUrl === 'string' ? upstreamUrl : undefined, skipLargeFiles === true)
  return dest
})

handle('repo:update', (_e, cwd: string, gitUrl: string, upstreamUrl?: string) => updateCheckout(checkoutsRoot(), cwd, String(gitUrl), typeof upstreamUrl === 'string' ? upstreamUrl : undefined))

handle('repo:cancel-clone', (_e, taskId: string) => cancelClone(String(taskId)))

handle('repo:files', (_e, gitUrl: string) => listProjectFiles(checkoutsRoot(), String(gitUrl)))

handle('repo:search', (_e, req: { gitUrl?: unknown; query?: unknown; matchCase?: unknown }) => searchProjectContent(checkoutsRoot(), String(req?.gitUrl), String(req?.query), !!req?.matchCase))

handle('repo:file', (_e, req: { gitUrl?: unknown; path?: unknown }) => readProjectFile(checkoutsRoot(), String(req?.gitUrl), String(req?.path)))
handle('checkout:files', (_e, cwd: string) => listCheckoutFiles(validateCheckout(checkoutsRoot(), cwd)))
handle('checkout:search', (_e, req: { cwd?: unknown; query?: unknown; matchCase?: unknown }) => searchCheckoutContent(validateCheckout(checkoutsRoot(), String(req?.cwd)), String(req?.query), !!req?.matchCase))
handle('checkout:read', (_e, req: { cwd?: unknown; path?: unknown }) => readCheckoutFile(validateCheckout(checkoutsRoot(), String(req?.cwd)), req?.path))
handle('checkout:write', (_e, req: { cwd?: unknown; path?: unknown; text?: unknown; baseVersion?: unknown; force?: unknown }) =>
  writeCheckoutFile(validateCheckout(checkoutsRoot(), String(req?.cwd)), req?.path, req?.text, req?.baseVersion, !!req?.force))

handle('checkout:attach', (_e, req: { cwd?: unknown; name?: unknown; data?: unknown }) =>
  saveAttachment(validateCheckout(checkoutsRoot(), String(req?.cwd)), req?.name, req?.data))

handle('history:list', async (_e, req: { gitUrl?: unknown; cwd?: unknown }) => {
  if (req?.cwd === undefined) return projectHistory(checkoutsRoot(), String(req?.gitUrl))
  const cwd = validateCheckout(checkoutsRoot(), req.cwd)
  await repairSatellite(checkoutsRoot(), cwd) // history needs the shared objects
  return checkoutHistory(cwd)
})
/** The repository to look a listed commit up in. */
const historyDir = (req: { gitUrl?: unknown; cwd?: unknown }) => (req?.cwd === undefined ? projectDir(checkoutsRoot(), String(req?.gitUrl)) : validateCheckout(checkoutsRoot(), req.cwd))
handle('history:commit', (_e, req: { gitUrl?: unknown; cwd?: unknown; sha?: unknown }) => commitDetail(historyDir(req), String(req?.sha)))
handle('history:summary', async (_e, req: { gitUrl?: unknown; cwd?: unknown; sha?: unknown; harness?: unknown }) =>
  ({ summary: await summarizeCommit(historyDir(req), String(req?.sha), isHarnessId(req?.harness) ? req.harness : 'claude') }))

handle('agent:send', async (_e, req: Record<string, unknown>) => {
  const v = validateSend(checkoutsRoot(), req)
  await repairSatellite(checkoutsRoot(), v.req.cwd) // rebuilds the shared history if it was deleted by hand
  runner.send(v.taskId, v.req)
})

handle('repo:setup', async (_e, taskId: string, cwd: string, takenPorts: unknown, phase?: unknown, fastInstall?: unknown, trusted?: unknown) => {
  const dir = validateCheckout(checkoutsRoot(), cwd)
  const taken = Array.isArray(takenPorts) ? takenPorts.filter((p): p is number => Number.isInteger(p)) : []
  return setupCheckout(dir, {
    takenPorts: taken,
    phase: phase === 'install' || phase === 'port' ? phase : 'all',
    fastInstall: fastInstall === true,
    trusted: trusted === true,
    onProgress: (line) => { emitProgress(taskId, line); lanBroadcast?.({ kind: 'progress', taskId, line }) },
  })
})

handle('repo:github-repos', () => listMyRepos().catch(() => undefined))
handle('repo:fork-parent', (_e, gitUrl: string) => findForkParent(String(gitUrl)).catch(() => undefined))
handle('repo:probe', (_e, gitUrl: string) => probeRepo(checkoutsRoot(), String(gitUrl)))
handle('repo:discard-planet', (_e, gitUrl: string) => discardPlanet(checkoutsRoot(), String(gitUrl)))
handle('repo:change-origin', (_e, oldUrl: string, newUrl: string) => changeOrigin(checkoutsRoot(), String(oldUrl), String(newUrl)))

handle('devserver:start', (_e, req: Record<string, unknown>) => {
  const v = validateDevStart(checkoutsRoot(), req)
  devServers.start(v.taskId, v)
})
handle('devserver:stop', (_e, taskId: string) => devServers.stop(String(taskId)))
handle('runcommand:start', (_e, req: Record<string, unknown>) => {
  const v = validateRunStart(checkoutsRoot(), req)
  runCommands.start(v.taskId, v)
})
handle('runcommand:stop', (_e, taskId: string) => runCommands.stop(String(taskId)))

handle('agent:approve', (_e, id: string, decision: { allow?: boolean; remember?: boolean; message?: string; answers?: unknown }) => {
  const d: Decision = decision?.allow ? { allow: true, remember: !!decision.remember, answers: cleanAnswers(decision.answers) } : { allow: false, message: typeof decision?.message === 'string' ? decision.message : undefined }
  if (!broker.respond(String(id), d)) throw new Error('This approval request is no longer pending.')
})

handle('repo:state', (_e, cwd: string, targetBranch?: string, fetchRemotes?: boolean) => getRepoState(validateCheckout(checkoutsRoot(), cwd), targetBranch, checkoutsRoot(), fetchRemotes === true))

handle('repo:diff', (_e, cwd: string, targetBranch?: string) => getRepoDiff(validateCheckout(checkoutsRoot(), cwd), targetBranch, checkoutsRoot()))

handle('repo:refresh-planet', (_e, gitUrl: string, minutes: number, upstreamUrl?: string) => refreshProjectPlanet(checkoutsRoot(), String(gitUrl), minutes, typeof upstreamUrl === 'string' ? upstreamUrl : undefined))

handle('repo:remove', (_e, cwd: string, force?: boolean) => removeCheckout(checkoutsRoot(), cwd, force === true))

handle('repo:stats', async (_e, req: { issuesUrl?: string; ciUrl?: string }) =>
  getRepoStats(req?.issuesUrl, req?.ciUrl, req?.ciUrl ? await planetHeadSha(checkoutsRoot(), String(req.ciUrl)) : undefined))

handle('repo:ci-runs', (_e, req: unknown) => listCiRuns(req))

handle('repo:commit-ci', (_e, req: { ciUrl?: string; sha?: unknown }) => getCommitCi(req?.ciUrl, req?.sha))

handle('repo:commits-ci', (_e, req: { ciUrl?: string; shas?: unknown }) => getCommitsCi(req?.ciUrl, req?.shas))

handle('repo:commits-prs', (_e, req: { prUrl?: string; shas?: unknown }) => getCommitsPrs(req?.prUrl, req?.shas))

handle('repo:default-branch-ci', (_e, req: { ciUrl?: string; shas?: unknown }) => getDefaultBranchCi(req?.ciUrl, req?.shas))

handle('agent:summarize', async (_e, req: unknown) => ({ summary: await summarizeCommand(validateSummarize(req)) }))

handle('agent:search', async (_e, req: unknown) => ({ answer: await askAiSearch(validateAiSearch(req)) }))
handle('agent:progress', async (_e, req: unknown) => ({ answer: await askProgress(validateProgress(req)) }))
handle('agent:steer', (_e, raw: Record<string, unknown>) => {
  const { taskId, req } = validateSend(checkoutsRoot(), raw)
  return runner.steer(taskId, req)
})
handle('agent:interrupt', (_e, taskId: string) => {
  if (!SAFE_ID.test(String(taskId))) throw new Error('Invalid task id')
  return runner.interrupt(String(taskId))
})

handle('checkout:open-file', (_e, req: { cwd?: unknown; path?: unknown }) => openFile(resolveInCheckout(validateCheckout(checkoutsRoot(), String(req?.cwd)), req?.path)))
handle('checkout:open-folder', (_e, cwd: string) => openFolder(validateCheckout(checkoutsRoot(), cwd)))
handle('checkout:open-terminal', (_e, cwd: string, command?: string) => openTerminal(validateCheckout(checkoutsRoot(), cwd), typeof command === 'string' ? command : undefined))

handle('issues:list', (_e, req: unknown) => listIssues(req))
handle('pulls:list', (_e, req: unknown) => listPullRequests(req))
handle('pulls:draft-review', (_e, req: unknown) => createDraftReview(req))

handle('gitlab:accounts', () => gitlabAccounts())
handle('gitlab:sign-in', (_e, req: unknown) => startGitLabSignIn(req))
handle('gitlab:sign-out', (_e, req: unknown) => gitlabSignOut(req))

handle('app:busy-agents', (_e, n: unknown) => { busyAgents = Number.isFinite(n) ? Math.max(0, Math.floor(n as number)) : 0 })
handle('telemetry:send', (_e, report: unknown) => sendTelemetry(report, app.getVersion(), { useDefault: app.isPackaged }))

handle('state:load', () => loadState(stateFile()))
handle('state:save', (_e, text: string) => saveState(stateFile(), String(text)))

// Sharing the state with browsers, in remote mode: the window is one more client of the hub, and leads while it is open.
const windowClient = (e: IpcMainInvokeEvent) => `window-${e.sender.id}`
handle('sync:join', (e) => {
  if (!hub) return null
  const { sender } = e
  const id = sender.id
  const member: Participant = { preferred: true, send: (msg) => { if (!sender.isDestroyed()) sender.send('sync:message', msg) } }
  if (!joined.has(id)) sender.once('destroyed', () => { hub?.leave(`window-${id}`); joined.delete(id) })
  joined.set(id, member)
  return hub.join(windowClient(e), member)
})
handle('sync:load', (e) => hub!.load(windowClient(e)))
handle('sync:changes', (e, base: unknown, ops: unknown, selectedId: unknown) => hub!.apply(windowClient(e), Number(base), ops as Op[], typeof selectedId === 'string' ? selectedId : undefined))

const signIn = reopenAtSignIn(app, { packaged: app.isPackaged })
app.on('browser-window-created', (_e, win) => win.on('session-end', signIn.sessionEnded))

let stoppingForQuit = false
app.on('before-quit', (e) => {
  if (!confirmQuit(BrowserWindow.getAllWindows()[0])) { e.preventDefault(); return }
  signIn.quitting()
  if (stoppingForQuit) return // the second time round, once everything has had its chance to stop
  runner.killAll(); devServers.killAll(); runCommands.killAll(); killSetups(); broker.stop()
  if (hasStragglers()) {
    // Agents are asked to stop, not killed, so that they can stop what they started. Give them a moment, then kill what is left.
    stoppingForQuit = true
    e.preventDefault()
    void finishStopping(3000).then(() => app.quit())
  }
})

/**
 * Remote mode (TUSKA_REMOTE=1 or TUSKA_HOST; docs/LAN_RUNNING.md): besides its own window, the app serves its page and the
 * same API the dev backend has to browsers on other machines, behind a password. They share this process's agents and data.
 * Port TUSKA_WEB_PORT (5173), on TUSKA_HOST (127.0.0.1, for a reverse proxy on this machine, unless set).
 */
async function startRemoteServer() {
  let remote
  try { remote = remoteSettings() } catch (e) {
    console.error(`[tuska] ${(e as Error).message}`)
    app.exit(1)
    return
  }
  if (!remote) return
  const userData = app.getPath('userData')
  const auth = new RemoteAuth(path.join(userData, 'remote-auth.json'), remote.password)
  await auth.ready
  const backend = createHttpBackend({
    checkouts: checkoutsRoot(), hub: (hub = new StateHub(stateFile())), onProgress: emitProgress, details: `${app.getVersion()}, serving the network, data in ${userData}`,
    appVersion: app.getVersion(), dogfood: false, selfDir: '', telemetryDefault: app.isPackaged,
    runner, broker, runCommands, devServers, auth, hosts: new Set(), origins: new Set(), staticDir: path.dirname(appIndexPath),
  })
  lanBroadcast = backend.broadcast
  const server = http.createServer(backend.listener)
  const port = Number(process.env.TUSKA_WEB_PORT ?? 5173)
  server.on('error', (e) => { console.error(`[tuska] cannot listen on ${remote.host}:${port}: ${e.message}`); app.exit(1) })
  await new Promise<void>((resolve) => server.listen(port, remote.host, () => {
    console.log(`[tuska] remote access on http://${remote.host}:${port}`)
    resolve()
  }))
}

/** The only things the interface asks the browser for: putting text on the clipboard (the Copy path button). */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write'])

app.whenReady().then(async () => {
  // Electron grants every permission request (camera, microphone, location, notifications...) unless told otherwise, and
  // the page shows text from agents and repositories. Nothing it needs is on that list.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)))
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission))
  signIn.started()
  await broker.start()
  await startRemoteServer()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
