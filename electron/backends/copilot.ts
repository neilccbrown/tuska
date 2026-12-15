import type { ChildProcess } from 'node:child_process'
import path from 'node:path'
import { HARNESSES, type AgentEvent, type AgentModel, type AgentTokens } from '../agentEvents'
import { resolveBinary, shimTarget } from '../bin'
import type { DirectRun } from '../approvals'
import { buildEnv } from '../env'
import { devServerEnv, stopAgent } from '../setup'
import { systemPromptFor } from './prompt'
import type { AgentBackend, BackendCheck, BackendContext, BackendRun, SendRequest } from './types'

// ---- The slice of @microsoft/copilot-sdk this backend uses ----
// Declared here (rather than imported) so the SDK is only loaded when a Copilot task actually runs, and so tests can
// stand in a fake. The real package's types are structurally compatible.

export interface CopilotSessionLike {
  on(handler: (event: { type: string; data?: any }) => void): () => void
  send(options: { prompt: string; mode?: 'immediate'; attachments?: { type: 'blob'; data: string; mimeType: string; displayName?: string }[] }): Promise<unknown>
  abort(): Promise<void>
  disconnect(): Promise<void>
}
export interface CopilotClientLike {
  start(): Promise<void>
  stop(): Promise<unknown>
  /** The runtime the client started. Private in the SDK's types, but the only way to reach its process tree. */
  cliProcess?: ChildProcess | null
  getAuthStatus(): Promise<{ isAuthenticated: boolean; statusMessage?: string }>
  rpc?: { account: { getQuota(params: Record<string, never>): Promise<{ quotaSnapshots?: unknown }> } }
  listModels?(): Promise<{ id: string; supportedReasoningEfforts?: string[]; policy?: { state?: string } }[]>
  createSession(options: Record<string, unknown>): Promise<CopilotSessionLike>
  resumeSession(sessionId: string, options: Record<string, unknown>): Promise<CopilotSessionLike>
}
export interface CopilotSdk {
  CopilotClient: new (options: Record<string, unknown>) => CopilotClientLike
  RuntimeConnection: { forSpawnedStdio(options: { path?: string; env?: Record<string, string | undefined>; workingDirectory?: string }): unknown }
  defineTool(name: string, config: { description?: string; skipPermission?: boolean; handler?: (args: any) => unknown }): unknown
}

export const loadCopilotSdk = async (): Promise<CopilotSdk> => (await import('@microsoft/copilot-sdk')) as unknown as CopilotSdk

// ---- Finding the Copilot CLI ----

/**
 * The Copilot command-line program to run: COPILOT_CLI_PATH, else `copilot` on the PATH (or the usual install folders).
 * The app does not ship it (it is about 250 MB); the SDK in node_modules is only the client. undefined if there is none,
 * in which case the SDK looks for a runtime of its own, which exists only in a development checkout.
 */
export function resolveCopilot(env: NodeJS.ProcessEnv = process.env, find: (name: string) => string | undefined = resolveBinary): string | undefined {
  const cli = env.COPILOT_CLI_PATH || find('copilot')
  return cli && (shimTarget(cli) ?? cli) // the SDK cannot start a Windows .cmd launcher, but does run the script inside
}

/** How the SDK words its failure to find a runtime to start (a missing path, platform package or file). */
const NO_RUNTIME = /Could not resolve|not found|is required|ENOENT|Cannot find/i

/** What to tell the user when there is no Copilot CLI to run. */
export const COPILOT_MISSING = `Tuska could not find the GitHub Copilot CLI. Install it (${HARNESSES.copilot.installUrl}), or set COPILOT_CLI_PATH to its full path, then send your prompt again.`

// ---- Environment ----

/**
 * What the Copilot runtime (and so every command it runs) gets: the allow-list from env.ts plus this task's dev-server
 * port. When the app itself runs on Electron the runtime is started with Electron's own binary, which must then behave
 * as plain Node.
 */
export function copilotEnv(devPort: number | undefined, guardPath: string | undefined, source: NodeJS.ProcessEnv = process.env, electron = !!process.versions.electron): Record<string, string> {
  const base = buildEnv('copilot', source)
  return { ...base, ...(devPort ? devServerEnv(devPort, guardPath, base) : {}), ...(electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }
}

// ---- Translating Copilot's session events into AgentEvents ----

/** Copilot's built-in tools by Claude's names, so the transcript's per-tool presentation (command lines, file paths) applies. */
const TOOL_NAMES: Record<string, string> = {
  bash: 'Bash', shell: 'Bash', powershell: 'Bash',
  view: 'Read', read: 'Read', read_file: 'Read',
  edit: 'Edit', str_replace_editor: 'Edit', replace: 'Edit',
  create: 'Write', write: 'Write', write_file: 'Write',
  grep: 'Grep', glob: 'Glob', web_fetch: 'WebFetch',
}

export function toolNameFor(name: string): string {
  return TOOL_NAMES[name.toLowerCase()] ?? name
}

/** The arguments of a tool call, as an object whose file path is under `file_path` so the interface can show and shorten it. */
function toolInput(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {}
  const a = { ...(args as Record<string, unknown>) }
  if (a.file_path === undefined && typeof a.path === 'string') a.file_path = a.path
  return a
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** Mutable state of one run's translation. */
export interface CopilotRunState {
  startedAt: number
  turns: number
  tokens: AgentTokens
  denials: { tool: string; detail: string }[]
  error?: string
}

export const newRunState = (now = Date.now()): CopilotRunState => ({ startedAt: now, turns: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, denials: [] })

/** Translates one Copilot session event; `idle` ends the run (the result is built by `resultEvent`). */
export function translateCopilotEvent(ev: { type: string; data?: any }, state: CopilotRunState): AgentEvent[] {
  const d = ev.data ?? {}
  switch (ev.type) {
    case 'assistant.message':
      state.turns++
      return typeof d.content === 'string' && d.content.trim() ? [{ type: 'text', text: d.content }] : []
    case 'assistant.reasoning':
      return typeof d.content === 'string' && d.content.trim() ? [{ type: 'thinking', text: d.content }] : []
    case 'tool.execution_start':
      return [{ type: 'tool_start', id: String(d.toolCallId), name: toolNameFor(String(d.toolName ?? '')), input: toolInput(d.arguments) }]
    case 'tool.execution_complete':
      return [{ type: 'tool_end', id: String(d.toolCallId), ok: d.success !== false, output: String(d.result?.content ?? d.error?.message ?? '') }]
    case 'assistant.usage':
      state.tokens.input += num(d.inputTokens)
      state.tokens.output += num(d.outputTokens)
      state.tokens.cacheRead += num(d.cacheReadTokens)
      state.tokens.cacheWrite += num(d.cacheWriteTokens)
      return allowanceFromQuota(d.quotaSnapshots)
    case 'session.error':
      state.error = String(d.message ?? 'Copilot reported an error')
      return []
  }
  return []
}

/** A friendlier name for Copilot's quota kinds ("premium_interactions" -> "Premium requests"). */
const QUOTA_LABELS: Record<string, string> = { premium_interactions: 'Premium', chat: 'Chat', completions: 'Completions' }

/**
 * The per-quota snapshots that come with a usage event (`remainingPercentage`, `resetDate`, whether the quota is
 * unlimited) as an allowance event. Unlimited quotas are left out: there is nothing to meter. Pure.
 */
export function allowanceFromQuota(snapshots: unknown): AgentEvent[] {
  if (!snapshots || typeof snapshots !== 'object') return []
  const windows = Object.entries(snapshots as Record<string, any>).flatMap(([key, q]) => {
    if (!q || q.isUnlimitedEntitlement === true || q.hasQuota === false || !Number.isFinite(q.remainingPercentage)) return []
    const reset = Date.parse(String(q.resetDate ?? ''))
    // Copilot quotas are monthly: the window opens a calendar month before it resets, which gives the bar its elapsed-time track.
    let minutes: number | undefined
    if (Number.isFinite(reset)) { const start = new Date(reset); start.setUTCMonth(start.getUTCMonth() - 1); minutes = Math.round((reset - start.getTime()) / 60_000) }
    return [{ label: QUOTA_LABELS[key] ?? key.replace(/_/g, ' '), minutes, utilization: Math.min(1, Math.max(0, 1 - q.remainingPercentage / 100)), resetsAt: Number.isFinite(reset) ? Math.floor(reset / 1000) : undefined }]
  })
  return windows.length ? [{ type: 'allowance', harness: 'copilot', windows }] : []
}

export function resultEvent(state: CopilotRunState, now = Date.now()): AgentEvent {
  return {
    type: 'result',
    ok: !state.error,
    durationMs: now - state.startedAt,
    turns: state.turns,
    tokens: state.tokens,
    denials: state.denials,
    error: state.error,
  }
}

// ---- Permissions ----

/** What the approval card should show for a Copilot permission request: Claude-style tool name and input. */
export function describePermission(request: any): { toolName: string; input: Record<string, unknown> } {
  switch (request?.kind) {
    case 'shell': return { toolName: 'Bash', input: { command: String(request.fullCommandText ?? '') } }
    case 'write': return { toolName: 'Write', input: { file_path: String(request.fileName ?? '') } }
    case 'read': return { toolName: 'Read', input: { file_path: String(request.path ?? '') } }
    case 'url': return { toolName: 'WebFetch', input: { url: String(request.url ?? '') } }
    case 'mcp': return { toolName: String(request.toolName ?? 'mcp'), input: toolInput(request.args) }
    case 'custom-tool': return { toolName: String(request.toolName ?? 'custom-tool'), input: toolInput(request.args) }
    default: return { toolName: String(request?.kind ?? 'unknown'), input: {} }
  }
}

const inside = (cwd: string, file: string) => {
  const rel = path.relative(path.resolve(cwd), path.resolve(cwd, file))
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * Reading is always allowed, and so is writing inside the task's checkout (the equivalent of Claude's accept-edits mode).
 * Everything else asks the user through the approval card, unless the task already allows that exact action; with no
 * broker it is refused.
 */
export function permissionHandler(cwd: string, approval: DirectRun | undefined, state: CopilotRunState) {
  return async (request: any): Promise<{ kind: 'approve-once' } | { kind: 'reject'; feedback?: string }> => {
    if (request?.kind === 'read' && request.managedApprovalRequired !== true) return { kind: 'approve-once' }
    if (request?.kind === 'write' && request.managedApprovalRequired !== true && typeof request.fileName === 'string' && inside(cwd, request.fileName)) return { kind: 'approve-once' }
    const { toolName, input } = describePermission(request)
    const detail = String(input.command ?? input.file_path ?? input.url ?? '')
    if (!approval) {
      state.denials.push({ tool: toolName, detail })
      return { kind: 'reject', feedback: 'This action requires approval' }
    }
    const decision = await approval.ask(toolName, input)
    if (decision.allow) return { kind: 'approve-once' }
    state.denials.push({ tool: toolName, detail })
    return { kind: 'reject', feedback: decision.message ?? 'The user declined this action.' }
  }
}

const attachments = (images: SendRequest['images']) =>
  (images?.length ? { attachments: images.map((i) => ({ type: 'blob' as const, data: i.data, mimeType: i.mediaType, displayName: i.name })) } : {})

// ---- Shutting down ----

/** How long the runtime has to answer each request to shut down before it is killed instead. */
export const CLOSE_GRACE_MS = 5000

/** Whether `step` succeeded in time. A runtime that is stuck never answers, so nothing may wait on it without a limit. */
const succeeds = (step: Promise<unknown>, ms: number) => new Promise<boolean>((resolve) => {
  const timer = setTimeout(() => resolve(false), ms)
  step.then(() => { clearTimeout(timer); resolve(true) }, () => { clearTimeout(timer); resolve(false) })
})

// ---- The backend ----

/**
 * Runs one prompt per Copilot runtime process: each prompt starts its own runtime (so its environment and working
 * directory are this task's alone), continues the task's session by the id the app generated, and stops the runtime
 * again, as `claude -p` does for Claude.
 */
export class CopilotBackend implements AgentBackend {
  readonly id = 'copilot'
  readonly label = HARNESSES.copilot.label
  readonly capabilities = HARNESSES.copilot.capabilities

  /** `find` looks a program up by name; tests replace it so the result does not depend on what is installed. */
  constructor(
    private loadSdk: () => Promise<CopilotSdk> = loadCopilotSdk,
    private find: (name: string) => string | undefined = resolveBinary,
    private stopping: { windows?: boolean; kill?: (child: ChildProcess) => void; graceMs?: number } = {},
  ) {}

  async check(): Promise<BackendCheck> {
    let client: CopilotClientLike | undefined
    try {
      const sdk = await this.loadSdk()
      client = new sdk.CopilotClient({ mode: 'coding-agent', runtime: sdk.RuntimeConnection.forSpawnedStdio({ path: resolveCopilot(process.env, this.find), env: copilotEnv(undefined, undefined) }) })
      await client.start()
      return (await client.getAuthStatus()).isAuthenticated ? { ok: true } : { ok: false, problem: 'signed-out' }
    } catch {
      return { ok: false, problem: 'missing' }
    } finally {
      await client?.stop().catch(() => {})
    }
  }

  /** The account's quotas as the runtime reports them (`account.getQuota`), without a session or a prompt. Nothing if there is no Copilot CLI. */
  probeUsage(): Promise<AgentEvent[]> {
    return this.ask(async (client) => allowanceFromQuota((await client.rpc?.account.getQuota({}))?.quotaSnapshots))
  }

  /** The models the account may pick. None where Copilot only offers to choose for itself, as some plans do. */
  listModels(): Promise<AgentModel[]> {
    return this.ask(async (client) => ((await client.listModels?.()) ?? [])
      .filter((m) => m.id && m.id !== 'auto' && m.policy?.state !== 'disabled')
      .map((m) => ({ id: m.id, efforts: m.supportedReasoningEfforts ?? [] })))
  }

  /** Starts a runtime, asks it one thing and stops it again. Empty if there is no CLI, nobody is signed in, or it fails. */
  private async ask<T>(question: (client: CopilotClientLike) => Promise<T[]>): Promise<T[]> {
    if (!resolveCopilot(process.env, this.find)) return []
    let client: CopilotClientLike | undefined
    try {
      const sdk = await this.loadSdk()
      client = new sdk.CopilotClient({ mode: 'coding-agent', runtime: sdk.RuntimeConnection.forSpawnedStdio({ path: resolveCopilot(process.env, this.find), env: copilotEnv(undefined, undefined) }) })
      await client.start()
      if (!(await client.getAuthStatus()).isAuthenticated) return []
      return await question(client)
    } catch {
      return []
    } finally {
      await client?.stop().catch(() => {})
    }
  }

  start(req: SendRequest, ctx: BackendContext): BackendRun {
    const state = newRunState()
    const cli = resolveCopilot(process.env, this.find)
    let session: CopilotSessionLike | undefined
    let client: CopilotClientLike | undefined
    let approval: DirectRun | undefined
    let aborted = false
    let finished = false
    let prompted = false
    let sdkLoaded = false // a package that cannot even be loaded is reported as it is

    const { windows = process.platform === 'win32', kill = stopAgent, graceMs = CLOSE_GRACE_MS } = this.stopping

    const finish = async (code: number | null, stderr: string) => {
      if (finished) return
      finished = true
      const runtime = client?.cliProcess // noted now: the client forgets it as it stops
      // Windows has no way to ask a runtime to stop what it is running: its whole tree is killed, and first, since once a
      // parent has gone (by being asked to abort, or to stop) the programs under it can no longer be found.
      const killFirst = aborted && windows && !!runtime
      if (killFirst) kill(runtime)
      const aborting = !killFirst && aborted && session ? await succeeds(session.abort(), graceMs) : true
      approval?.end()
      if (killFirst) void client?.stop().catch(() => {}) // only to release what the SDK holds
      else {
        const closed = aborting
          && (!session || await succeeds(session.disconnect(), graceMs))
          && (!client || await succeeds(client.stop(), graceMs))
        if (!closed && runtime) kill(runtime)
      }
      ctx.exit(code, stderr)
    }

    const go = async () => {
      const sdk = await this.loadSdk()
      sdkLoaded = true
      if (aborted) return
      client = new sdk.CopilotClient({
        mode: 'coding-agent',
        runtime: sdk.RuntimeConnection.forSpawnedStdio({ path: cli, env: copilotEnv(req.devPort, ctx.portGuardPath), workingDirectory: req.cwd }),
      })
      await client.start()
      // Interrupted while starting: the run is over, but this runtime may have come up after it was told to stop.
      if (aborted) return void client.stop().catch(() => {})
      const auth = await client.getAuthStatus()
      if (!auth.isAuthenticated) return finish(1, `GitHub Copilot is not signed in. ${auth.statusMessage ?? 'Run `copilot login` (or `gh auth login`) in a terminal, or set COPILOT_GITHUB_TOKEN, then send your prompt again.'}`)
      if (aborted) return

      approval = ctx.broker?.ready ? ctx.broker.beginDirectRun(ctx.taskId, req.allowRules) : undefined
      const options: Record<string, unknown> = {
        workingDirectory: req.cwd,
        systemMessage: { mode: 'append', content: systemPromptFor(req) },
        permissions: { onRequest: permissionHandler(req.cwd, approval, state) },
        // The app's own tool, run in this process (no server, no token); it only opens the diff in the user's window.
        tools: { definitions: [sdk.defineTool('show_diff', {
          description: 'Open the diff of this task\'s changes in the Tuska window the user is looking at.',
          skipPermission: true,
          handler: () => { ctx.emit({ type: 'ui_request', action: 'show_diff' }); return 'The diff is now open in the user\'s window.' },
        })] },
        ...(req.model ? { model: req.model } : {}),
        ...(req.effort ? { reasoningEffort: req.effort } : {}),
      }
      // The app's own record can be wrong, so if the session to continue is not there, start it afresh.
      session = req.resume
        ? await client.resumeSession(req.sessionId, options).catch(() => client!.createSession({ ...options, sessionId: req.sessionId }))
        : await client.createSession({ ...options, sessionId: req.sessionId })
      if (aborted) return

      ctx.emit({ type: 'session', model: req.model ?? '', cwd: req.cwd, toolCount: 0 })
      session.on((ev) => {
        if (finished || aborted) return
        if (ev.type === 'session.idle') {
          ctx.emit(resultEvent(state))
          void finish(null, '')
          return
        }
        for (const e of translateCopilotEvent(ev, state)) ctx.emit(e)
      })
      await session.send({ prompt: req.prompt, ...attachments(req.images) })
      prompted = true
    }

    go().then(
      // `go` returns once the prompt is sent (or the run was refused); the run itself ends on session.idle.
      () => {},
      (e) => {
        const text = e instanceof Error ? e.message : String(e)
        // With no CLI to run, the SDK's complaint about not finding a runtime is replaced by where to get one.
        void finish(-1, sdkLoaded && !cli && !session && NO_RUNTIME.test(text) ? COPILOT_MISSING : text)
      },
    )

    return {
      steer: async (prompt, images) => {
        if (!prompted || finished || aborted || !session) return false
        await session.send({ prompt, mode: 'immediate', ...attachments(images) })
        return true
      },
      interrupt: () => {
        aborted = true
        void finish(null, '')
      },
    }
  }
}
