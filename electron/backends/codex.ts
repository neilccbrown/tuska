import { execFile, spawn } from 'node:child_process'
import path from 'node:path'
import { HARNESSES, type AgentEvent, type AgentTokens } from '../agentEvents'
import { resolveBinary } from '../bin'
import { buildEnv } from '../env'
import { devServerEnv } from '../setup'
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
export function codexArgs(req: SendRequest, env: NodeJS.ProcessEnv = process.env): string[] {
  const sandbox = codexSandbox(env)
  const config = [
    `sandbox_mode=${toml(sandbox)}`,
    `approval_policy=${toml('never')}`, // `exec` cannot ask: without this it warns that it is configured to
    ...(sandbox === 'workspace-write' ? [`sandbox_workspace_write.writable_roots=${toml([path.join(req.cwd, '.git')])}`, 'sandbox_workspace_write.network_access=true'] : []),
    `developer_instructions=${toml(systemPromptFor(req))}`,
    ...(req.model ? [`model=${toml(req.model)}`] : []),
  ].flatMap((c) => ['-c', c])
  // A new conversation is made in the checkout (-C); a continued one runs where it is started, as `resume` has no -C.
  return req.resume ? ['exec', 'resume', '--json', ...config, req.sessionId, '-'] : ['exec', '--json', '-C', req.cwd, ...config, '-']
}

function run(bin: string, args: string[]): Promise<{ err: { code?: string | number } | null }> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 15000, env: codexEnv(undefined, undefined) }, (err) => resolve({ err }))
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

// ---- The backend ----

/** Runs one `codex exec --json` process per prompt, continuing the task's conversation by the thread id Codex chose. */
export class CodexBackend implements AgentBackend {
  readonly id = 'codex'
  readonly label = HARNESSES.codex.label
  readonly capabilities = HARNESSES.codex.capabilities

  async check(): Promise<BackendCheck> {
    const bin = resolveCodex() ?? 'codex'
    if ((await run(bin, ['--version'])).err?.code === 'ENOENT') return { ok: false, problem: 'missing' }
    // `login status` exits non-zero when nobody is signed in.
    return (await run(bin, ['login', 'status'])).err ? { ok: false, problem: 'signed-out' } : { ok: true }
  }

  start(req: SendRequest, ctx: BackendContext): BackendRun {
    const state = newCodexState()
    const child = spawn(resolveCodex() ?? 'codex', codexArgs(req), { cwd: req.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: codexEnv(req.devPort, ctx.portGuardPath) })

    let buf = ''
    let stderr = ''
    let exited = false
    const finish = (code: number | null, message: string) => {
      if (exited) return
      exited = true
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
      // A run that ended without a result says why with the last error Codex reported, else what it wrote to stderr.
      const why = !state.resultSent && code !== 0 ? state.lastError ?? stderr : stderr
      finish(code, !state.resultSent && code !== 0 && SIGNED_OUT.test(why) ? `${CODEX_SIGNED_OUT}\n\n${why}` : why)
    })

    // The prompt goes via stdin so it can never be mistaken for a CLI flag.
    child.stdin.end(req.prompt)
    return { interrupt: () => { child.kill() } }
  }
}
