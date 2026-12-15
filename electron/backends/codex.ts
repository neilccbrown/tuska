import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HARNESSES, type AgentEvent, type AgentModel, type AgentTokens } from '../agentEvents'
import { command, resolveBinary } from '../bin'
import { buildEnv } from '../env'
import { devServerEnv, guardAgainstOrphans, stopAgent } from '../setup'
import { systemPromptFor } from './prompt'
import type { AgentBackend, BackendCheck, BackendContext, BackendRun, SendRequest } from './types'

// ---- Finding and running the Codex CLI ----

/** The Codex command-line program: CODEX_BIN, else `codex` on the PATH (or the usual install folders). */
export function resolveCodex(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.CODEX_BIN || resolveBinary('codex')
}

/** What to tell the user when there is no Codex CLI to run. */
export const CODEX_MISSING = `Tuska could not find the OpenAI Codex CLI. Install it (${HARNESSES.codex.installUrl}), or set CODEX_BIN to its full path, then send your prompt again.`
const CODEX_SIGNED_OUT = 'OpenAI Codex is not signed in. Run `codex login` in a terminal, then send your prompt again.'
const SIGNED_OUT = /not logged in|please (log|sign) ?in|\b401\b|unauthori[sz]ed|invalid.*(token|credentials)|token.*expired/i

/**
 * What Codex (and so every command it runs) gets: the allow-list from env.ts (Codex's own sign-in variables, none of the
 * other agents' credentials) plus this task's dev-server port. Its login itself lives in ~/.codex, found through HOME.
 */
export function codexEnv(devPort: number | undefined, guardPath: string | undefined, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const base = buildEnv('codex', source)
  return { ...base, ...(devPort ? devServerEnv(devPort, guardPath, base) : {}) }
}

const SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access']

/**
 * How much of the machine Codex's shell commands may touch. `codex exec` cannot ask the user (it refuses whatever needs
 * approval), so the sandbox is the whole safety net. The default, `workspace-write`, lets commands write only inside the
 * task's checkout (and its `.git`, which Codex otherwise protects, so that committing works) and reach the network (git
 * push, `gh`, package installs). TUSKA_CODEX_SANDBOX=read-only or danger-full-access overrides it; the latter removes the
 * sandbox entirely and must be asked for.
 */
export function codexSandbox(env: NodeJS.ProcessEnv = process.env): string {
  const m = env.TUSKA_CODEX_SANDBOX
  return m && SANDBOXES.includes(m) ? m : 'workspace-write'
}

/** A value for `-c key=value`: JSON strings and arrays are valid TOML. */
const toml = (v: unknown) => JSON.stringify(v)

/** The command-line arguments for one prompt (the prompt itself goes in on stdin). */
export function codexArgs(req: SendRequest, env: NodeJS.ProcessEnv = process.env, ui?: { url: string; tokenEnv: string }): string[] {
  const sandbox = codexSandbox(env)
  const config = [
    `sandbox_mode=${toml(sandbox)}`,
    `approval_policy=${toml('never')}`, // `exec` cannot ask: without this it warns that it is configured to
    ...(sandbox === 'workspace-write' ? [`sandbox_workspace_write.writable_roots=${toml([path.join(req.cwd, '.git')])}`, 'sandbox_workspace_write.network_access=true'] : []),
    `developer_instructions=${toml(systemPromptFor(req))}`,
    // The app's own tools (show_diff), as an MCP server; its token comes from the environment, never the command line.
    ...(ui ? [`mcp_servers.tuska={url=${toml(ui.url)},bearer_token_env_var=${toml(ui.tokenEnv)},default_tools_approval_mode=${toml('approve')}}`] : []),
    ...(req.model ? [`model=${toml(req.model)}`] : []),
    ...(req.effort ? [`model_reasoning_effort=${toml(req.effort)}`] : []),
  ].flatMap((c) => ['-c', c])
  // A new conversation is made in the checkout (-C); a continued one runs where it is started, as `resume` has no -C.
  // `--image` goes before the config flags, never right before the `-`, which it could otherwise take for another file.
  const images = (req.images ?? []).flatMap((i) => ['--image', i.path])
  return req.resume ? ['exec', 'resume', '--json', ...images, ...config, req.sessionId, '-'] : ['exec', '--json', '-C', req.cwd, ...images, ...config, '-']
}

function run(bin: string, args: string[]): Promise<{ err: { code?: string | number } | null }> {
  return new Promise((resolve) => {
    execFile(...command(bin, args), { timeout: 15000, env: codexEnv(undefined, undefined) }, (err) => resolve({ err }))
  })
}

// ---- Translating Codex's JSONL events into AgentEvents ----

/** `/bin/zsh -lc 'git status'` is how Codex reports running `git status`; show the command itself. */
export function unwrapShell(command: string): string {
  const m = /^(?:\S*\/)?(?:ba|z|da|fi)?sh -lc (['"])([\s\S]*)\1$/.exec(command.trim())
  if (!m) return command
  return m[1] === '"' ? m[2].replace(/\\(["\\$`])/g, '$1') : m[2]
}

/** Mutable state of one run's translation. */
export interface CodexRunState {
  startedAt: number
  /** Tool calls announced, so one that arrives only as "completed" is announced first. */
  started: Set<string>
  tokens?: AgentTokens
  turns: number
  resultSent: boolean
  /** The conversation's id, which names its session file (where Codex records the account's limits). */
  threadId?: string
  /** The last error Codex reported, which says why a run that ended badly did. */
  lastError?: string
}

export const newCodexState = (now = Date.now()): CodexRunState => ({ startedAt: now, started: new Set(), turns: 0, resultSent: false })

const text = (v: unknown) => (typeof v === 'string' ? v : '')

/** Text of an MCP tool's result: its text blocks, else nothing. */
function mcpOutput(item: any): string {
  if (item.error?.message) return String(item.error.message)
  const blocks = item.result?.content
  return Array.isArray(blocks) ? blocks.map((b: any) => text(b?.text)).filter(Boolean).join('\n') : ''
}

/** The tool call an item stands for: how to announce it, and (once finished) how it ended. */
function toolFor(item: any): { name: string; input: Record<string, unknown>; ok: boolean; output: string } | undefined {
  switch (item?.type) {
    case 'command_execution':
      return { name: 'Bash', input: { command: unwrapShell(text(item.command)) }, ok: item.exit_code == null ? item.status !== 'failed' : item.exit_code === 0, output: text(item.aggregated_output) }
    case 'file_change': {
      const changes: { path: string; kind: string }[] = Array.isArray(item.changes) ? item.changes : []
      return { name: 'Edit', input: { file_path: changes[0]?.path ?? '', changes }, ok: item.status !== 'failed', output: changes.map((c) => `${c.kind} ${c.path}`).join('\n') }
    }
    case 'mcp_tool_call':
      return { name: `${text(item.server)}__${text(item.tool)}`, input: item.arguments && typeof item.arguments === 'object' ? item.arguments : {}, ok: item.status !== 'failed' && !item.error, output: mcpOutput(item) }
    case 'web_search':
      return { name: 'WebSearch', input: { query: text(item.query) }, ok: true, output: '' }
  }
  return undefined
}

/** Translates one JSONL event from `codex exec --json`. Pure apart from `state`. */
export function translateCodexEvent(ev: any, state: CodexRunState, cwd = ''): AgentEvent[] {
  switch (ev?.type) {
    case 'thread.started':
      state.threadId = text(ev.thread_id) || undefined
      return [{ type: 'session', model: '', cwd, toolCount: 0, sessionId: text(ev.thread_id) || undefined }]
    case 'item.started':
    case 'item.updated':
    case 'item.completed': {
      const item = ev.item
      const finished = ev.type === 'item.completed'
      if (finished && item?.type === 'agent_message') return text(item.text).trim() ? [{ type: 'text', text: item.text }] : []
      if (finished && item?.type === 'reasoning') return text(item.text).trim() ? [{ type: 'thinking', text: item.text }] : []
      if (item?.type === 'error') { if (finished) state.lastError = text(item.message) || state.lastError; return [] }
      const tool = toolFor(item)
      if (!tool) return []
      const id = String(item.id)
      const out: AgentEvent[] = []
      if (!state.started.has(id)) { state.started.add(id); out.push({ type: 'tool_start', id, name: tool.name, input: tool.input }) }
      if (finished) out.push({ type: 'tool_end', id, ok: tool.ok, output: tool.output })
      return out
    }
    case 'turn.completed': {
      state.turns++
      const u = ev.usage ?? {}
      const cached = Number(u.cached_input_tokens) || 0
      state.tokens = { input: Math.max(0, (Number(u.input_tokens) || 0) - cached), output: Number(u.output_tokens) || 0, cacheRead: cached, cacheWrite: Number(u.cache_write_input_tokens) || 0 }
      state.resultSent = true
      return [{ type: 'result', ok: true, durationMs: Date.now() - state.startedAt, turns: state.turns, tokens: state.tokens, denials: [] }]
    }
    case 'turn.failed': {
      state.resultSent = true
      const error = text(ev.error?.message) || state.lastError || 'Codex reported an error'
      return [{ type: 'result', ok: false, durationMs: Date.now() - state.startedAt, turns: state.turns, denials: [], error: SIGNED_OUT.test(error) ? `${CODEX_SIGNED_OUT}\n\n${error}` : error }]
    }
    case 'error': // also sent for retries ("Reconnecting..."), so it only explains a run that then ends badly
      state.lastError = text(ev.message) || state.lastError
      return []
  }
  return []
}

// ---- The account's limits ----

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * Turns the `rate_limits` Codex records in its session file (after each turn) into an allowance event: the `primary`
 * and `secondary` windows (percent used, length in minutes, reset time) and the credit balance. Pure.
 */
export function allowanceFromRateLimits(r: any): AgentEvent | undefined {
  if (!r || typeof r !== 'object') return undefined
  const windows = [r.primary, r.secondary].flatMap((w) =>
    num(w?.used_percent) ? [{ utilization: Math.min(1, Math.max(0, w.used_percent / 100)), minutes: num(w.window_minutes) ? w.window_minutes : undefined, resetsAt: num(w.resets_at) ? w.resets_at : undefined }] : [])
  const c = r.credits
  const credits = c && (c.has_credits === true || c.unlimited === true) ? { balance: Number.isFinite(Number(c.balance)) && c.balance !== null ? Number(c.balance) : undefined, unlimited: c.unlimited === true } : undefined
  if (!windows.length && !credits) return undefined
  return { type: 'allowance', harness: 'codex', windows, credits, plan: typeof r.plan_type === 'string' ? r.plan_type : undefined }
}

/** Codex's app-server reports limits in camelCase; Codex's session files use snake_case. This maps the former onto the latter. Pure. */
export function allowanceFromAppServer(result: any): AgentEvent | undefined {
  const r = result?.rateLimits
  if (!r || typeof r !== 'object') return undefined
  const w = (x: any) => (x ? { used_percent: x.usedPercent, window_minutes: x.windowDurationMins, resets_at: x.resetsAt } : undefined)
  const c = r.credits
  return allowanceFromRateLimits({
    primary: w(r.primary), secondary: w(r.secondary), plan_type: r.planType,
    credits: c ? { has_credits: c.hasCredits, unlimited: c.unlimited, balance: c.balance } : undefined,
  })
}

/** Sends one request to `codex app-server`, which starts no conversation (no tokens). undefined if Codex is missing, signed out or too slow. */
function askCodex(method: string, params: object | undefined, timeoutMs: number): Promise<any> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn> | undefined
    let buf = ''
    let done = false
    const finish = (out: unknown) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { child?.kill() } catch { /* already gone */ }
      resolve(out)
    }
    const timer = setTimeout(() => finish(undefined), timeoutMs)
    try {
      child = spawn(...command(resolveCodex() ?? 'codex', ['app-server', '--listen', 'stdio://']), { stdio: ['pipe', 'pipe', 'ignore'], env: codexEnv(undefined, undefined) })
      child.on('error', () => finish(undefined))
      child.on('close', () => finish(undefined))
      child.stdin?.on('error', () => { /* exited early */ })
      child.stdout?.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          try {
            const msg = JSON.parse(line)
            if (msg.id === 1) child!.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n' + JSON.stringify({ jsonrpc: '2.0', id: 2, method, params }) + '\n')
            else if (msg.id === 2) finish(msg.result)
          } catch { /* not JSON */ }
        }
      })
      child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'tuska', version: '0' } } }) + '\n')
    } catch { finish(undefined) }
  })
}

/** The account's limits. Nothing if they cannot be read. */
export async function probeCodexUsage(timeoutMs = 20000): Promise<AgentEvent[]> {
  const a = allowanceFromAppServer(await askCodex('account/rateLimits/read', undefined, timeoutMs))
  return a ? [a] : []
}

/** The models of app-server's `model/list` answer that Codex's own picker would show. Pure. */
export function modelsFromAppServer(result: any): AgentModel[] {
  if (!Array.isArray(result?.data)) return []
  return result.data.flatMap((m: any): AgentModel[] => {
    const id = text(m?.model) || text(m?.id)
    if (!id || m.hidden === true) return []
    const efforts = Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts.map((e: any) => text(e?.reasoningEffort)).filter(Boolean) : []
    return [{ id, efforts, ...(m.isDefault === true ? { isDefault: true } : {}) }]
  })
}

/** The newest `rate_limits` in a session file's text, if any. */
export function lastRateLimits(text: string): unknown {
  const at = text.lastIndexOf('"rate_limits"')
  if (at < 0) return undefined
  const start = text.lastIndexOf('\n', at) + 1
  const end = text.indexOf('\n', at)
  try { return JSON.parse(text.slice(start, end < 0 ? undefined : end))?.payload?.rate_limits } catch { return undefined }
}

/** Finds a conversation's session file (`sessions/YYYY/MM/DD/rollout-…-<id>.jsonl`), newest days first. */
function findSessionFile(threadId: string, home: string): string | undefined {
  const sub = (dir: string) => { try { return fs.readdirSync(dir).sort().reverse() } catch { return [] } }
  const root = path.join(home, 'sessions')
  for (const y of sub(root)) for (const m of sub(path.join(root, y))) for (const d of sub(path.join(root, y, m))) {
    const dir = path.join(root, y, m, d)
    const hit = sub(dir).find((f) => f.endsWith(`${threadId}.jsonl`))
    if (hit) return path.join(dir, hit)
  }
  return undefined
}

/** Reads the account's limits as Codex last recorded them for this conversation. Never throws. */
export function readCodexAllowance(threadId: string | undefined, env: NodeJS.ProcessEnv = process.env): AgentEvent | undefined {
  if (!threadId || !/^[\w-]+$/.test(threadId)) return undefined
  try {
    const file = findSessionFile(threadId, env.CODEX_HOME || path.join(os.homedir(), '.codex'))
    if (!file) return undefined
    const size = fs.statSync(file).size
    const len = Math.min(size, 512 * 1024) // the newest reading is near the end
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, size - len)
      return allowanceFromRateLimits(lastRateLimits(buf.toString('utf8')))
    } finally { fs.closeSync(fd) }
  } catch { return undefined }
}

// ---- The backend ----

/** Runs one `codex exec --json` process per prompt, continuing the task's conversation by the thread id Codex chose. */
export class CodexBackend implements AgentBackend {
  readonly id = 'codex'
  readonly label = HARNESSES.codex.label
  readonly capabilities = HARNESSES.codex.capabilities

  probeUsage(): Promise<AgentEvent[]> { return probeCodexUsage() }

  async listModels(): Promise<AgentModel[]> { return modelsFromAppServer(await askCodex('model/list', { limit: 100 }, 20000)) }

  async check(): Promise<BackendCheck> {
    const bin = resolveCodex() ?? 'codex'
    if ((await run(bin, ['--version'])).err?.code === 'ENOENT') return { ok: false, problem: 'missing' }
    // `login status` exits non-zero when nobody is signed in.
    return (await run(bin, ['login', 'status'])).err ? { ok: false, problem: 'signed-out' } : { ok: true }
  }

  start(req: SendRequest, ctx: BackendContext): BackendRun {
    const state = newCodexState()
    const ui = ctx.broker?.ready ? ctx.broker.beginUiRun(ctx.taskId) : undefined
    const child = spawn(...command(resolveCodex() ?? 'codex', codexArgs(req, process.env, ui)), { cwd: req.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...codexEnv(req.devPort, ctx.portGuardPath), ...(ui ? { [ui.tokenEnv]: ui.token } : {}) } })
    guardAgainstOrphans(child)

    let buf = ''
    let stderr = ''
    let exited = false
    const finish = (code: number | null, message: string) => {
      if (exited) return
      exited = true
      ui?.end()
      ctx.exit(code, message)
    }
    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        try {
          for (const e of translateCodexEvent(JSON.parse(line), state, req.cwd)) ctx.emit(e)
        } catch { /* ignore non-JSON output */ }
      }
    })
    child.stderr.on('data', (c: Buffer) => { stderr = (stderr + c.toString('utf8')).slice(-2000) })
    child.stdin.on('error', () => { /* process exited early; reported via close/error */ })
    child.on('error', (e) => finish(-1, (e as NodeJS.ErrnoException).code === 'ENOENT' ? CODEX_MISSING : e.message))
    child.on('close', (code) => {
      const allowance = readCodexAllowance(state.threadId ?? (req.resume ? req.sessionId : undefined))
      if (allowance) ctx.emit(allowance)
      // A run that ended without a result says why with the last error Codex reported, else what it wrote to stderr.
      const why = !state.resultSent && code !== 0 ? state.lastError ?? stderr : stderr
      finish(code, !state.resultSent && code !== 0 && SIGNED_OUT.test(why) ? `${CODEX_SIGNED_OUT}\n\n${why}` : why)
    })

    // The prompt goes via stdin so it can never be mistaken for a CLI flag.
    child.stdin.end(req.prompt)
    return { interrupt: () => { stopAgent(child) } }
  }
}
