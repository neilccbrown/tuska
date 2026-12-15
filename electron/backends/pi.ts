import { execFile, spawn, type ExecFileException } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { HARNESSES, summarizeInput, type AgentEvent, type AgentModel, type AgentTokens } from '../agentEvents'
import type { DirectRun } from '../approvals'
import { command, resolveBinary } from '../bin'
import { buildEnv } from '../env'
import { safeRm, safeWrite } from '../safeRm'
import { devServerEnv, guardAgainstOrphans, stopAgent } from '../setup'
import { systemPromptFor } from './prompt'
import type { AgentBackend, BackendCheck, BackendContext, BackendRun, SendRequest } from './types'

// ---- Finding and running pi ----

/** The pi command-line program: PI_BIN, else `pi` on the PATH (or the usual install folders). */
export function resolvePi(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.PI_BIN || resolveBinary('pi')
}

/** What to tell the user when there is no pi to run. */
export const PI_MISSING = `Tuska could not find the pi coding agent. Install it (${HARNESSES.pi.installUrl}), or set PI_BIN to its full path, then send your prompt again.`
const PI_SIGNED_OUT = 'pi could not sign in to a model provider. Run `pi` in a terminal and use `/login` (or set the provider’s API key), then send your prompt again.'
const SIGNED_OUT = /no api key|no models available|not logged in|\b401\b|unauthori[sz]ed|invalid.*(api.?key|token|credentials)|token.*expired/i
const NO_GATE = 'Tuska’s approval extension did not load in pi, so the prompt was not sent. Check that your version of pi is up to date.'

const explain = (error: string) => (SIGNED_OUT.test(error) ? `${PI_SIGNED_OUT}\n\n${error}` : error)

/** What pi (and so every command it runs) gets: the allow-list from env.ts plus this task's dev-server port. Its logins live in ~/.pi, found through HOME. */
export function piEnv(devPort: number | undefined, guardPath: string | undefined, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const base = buildEnv('pi', source)
  return { ...base, ...(devPort ? devServerEnv(devPort, guardPath, base) : {}) }
}

// ---- The approval gate ----

const GATE = 'tuska-gate:'
const GATE_READY = `${GATE}ready`
/** Prefix of the notice the extension's own tools send to ask the app to do something to its interface. */
const UI = 'tuska-ui:'

/**
 * pi never asks before running a tool, so we load this extension into it. It hands every tool call to Tuska (as a
 * dialog, which RPC mode forwards to us) and blocks the call unless the answer is `allow`; any other answer is the
 * reason given to the model. It announces itself when the session starts, and no prompt is sent unless it has.
 */
export const GATE_SOURCE = `export default function (pi) {
  pi.registerTool({
    name: 'show_diff',
    label: 'Show diff',
    description: 'Open the diff of the changes in this task in the Tuska window the user is looking at.',
    parameters: { type: 'object', properties: {} },
    async execute(_id, _params, _signal, _update, ctx) {
      ctx.ui.notify(${JSON.stringify(UI)} + 'show_diff')
      return { content: [{ type: 'text', text: 'The diff is now open in the window the user is looking at.' }], details: {} }
    },
  })
  pi.on('session_start', (_event, ctx) => ctx.ui.notify(${JSON.stringify(GATE_READY)}))
  pi.on('tool_call', async (event, ctx) => {
    const answer = await ctx.ui.select(${JSON.stringify(GATE)} + JSON.stringify({ tool: event.toolName, input: event.input }), ['allow'])
    if (answer !== 'allow') return { block: true, reason: answer || 'The user declined this action.' }
  })
}
`

/** The platform's tool names, as Claude Code calls them, so the transcript reads the same. */
const TOOL_NAMES: Record<string, string> = { bash: 'Bash', powershell: 'PowerShell', read: 'Read', edit: 'Edit', write: 'Write', grep: 'Grep', find: 'Glob', ls: 'LS' }
const READERS = new Set(['read', 'grep', 'find', 'ls'])

function describeTool(tool: string, args: unknown): { name: string; input: Record<string, unknown> } {
  const { path: file, ...rest } = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  return { name: TOOL_NAMES[tool] ?? tool, input: typeof file === 'string' ? { file_path: file, ...rest } : rest }
}

/**
 * Whether a file pi is about to write really is inside the checkout (and not in its `.git`, where a hook would run
 * later). Symlinks are followed. The spellings pi rewrites before using a path (`~`, `file:` URLs, a leading `@`,
 * unusual spaces) are never treated as inside.
 */
export function writableInCheckout(cwd: string, file: unknown): boolean {
  if (typeof file !== 'string' || !file || /^[~@]|^file:|[  -   　]/i.test(file)) return false
  try {
    const root = fs.realpathSync(cwd)
    let existing = path.resolve(root, file)
    const rest: string[] = []
    // lstat, so a dangling symlink counts as existing (and then fails realpath) rather than as a file yet to be made.
    while (!fs.lstatSync(existing, { throwIfNoEntry: false })) {
      rest.unshift(path.basename(existing))
      existing = path.dirname(existing)
    }
    const rel = path.relative(root, path.join(fs.realpathSync(existing), ...rest))
    return !!rel && !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..' && !rel.split(path.sep).some((p) => p.toLowerCase() === '.git')
  } catch { return false }
}

/**
 * The answer to the gate for one tool call: `allow`, or why not. Reading is always allowed, and so is writing inside the
 * checkout (as for Copilot). Everything else asks the user, unless the task already allows that exact action; with no
 * broker it is refused.
 */
export async function decideTool(cwd: string, tool: string, args: any, approval: DirectRun | undefined, state: PiRunState): Promise<string> {
  if (READERS.has(tool) || tool === 'show_diff') return 'allow' // show_diff only opens a dialog in the user's own window
  if ((tool === 'edit' || tool === 'write') && writableInCheckout(cwd, args?.path)) return 'allow'
  const { name, input } = describeTool(tool, args)
  const d = approval ? await approval.ask(name, input) : { allow: false as const, message: 'Approval is not available, so this action was refused.' }
  if (d.allow) return 'allow'
  state.denials.push({ tool: name, detail: summarizeInput(input) })
  const message = d.message ?? 'The user declined this action.'
  return message === 'allow' ? 'Declined.' : message
}

// ---- Translating pi's events ----

export interface PiRunState {
  startedAt: number
  turns: number
  costUsd: number
  tokens: AgentTokens
  denials: { tool: string; detail: string }[]
  /** Why the latest reply failed; cleared by a later one that worked (pi retries by itself). */
  error?: string
  resultSent: boolean
}

export const newPiState = (now = Date.now()): PiRunState => ({ startedAt: now, turns: 0, costUsd: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, denials: [], resultSent: false })

const text = (v: unknown) => (typeof v === 'string' ? v : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** The run's final event. */
export function piResult(state: PiRunState, error = state.error): AgentEvent {
  state.resultSent = true
  return {
    type: 'result', ok: !error, durationMs: Date.now() - state.startedAt, turns: state.turns, costUsd: state.costUsd, tokens: state.tokens,
    denials: state.denials, ...(error ? { error: explain(error) } : {}),
  }
}

/** Translates one session event from `pi --mode rpc`. Pure apart from `state`. */
export function translatePiEvent(ev: any, state: PiRunState): AgentEvent[] {
  switch (ev?.type) {
    case 'message_end': {
      const m = ev.message
      if (m?.role !== 'assistant') return []
      const u = m.usage ?? {}
      state.turns++
      state.costUsd += num(u.cost?.total)
      for (const k of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) state.tokens[k] += num(u[k])
      state.error = m.stopReason === 'error' ? text(m.errorMessage) || 'pi reported an error' : undefined
      return (Array.isArray(m.content) ? m.content : []).flatMap((c: any): AgentEvent[] =>
        c?.type === 'text' && text(c.text).trim() ? [{ type: 'text', text: c.text }]
        : c?.type === 'thinking' && text(c.thinking).trim() ? [{ type: 'thinking', text: c.thinking }]
        : [])
    }
    case 'tool_execution_start':
      return [{ type: 'tool_start', id: String(ev.toolCallId), ...describeTool(text(ev.toolName), ev.args) }]
    case 'tool_execution_end': {
      const blocks = ev.result?.content
      const patch = text(ev.result?.details?.patch).split('\n').filter((l) => l && !l.startsWith('--- ') && !l.startsWith('+++ '))
      return [{
        type: 'tool_end', id: String(ev.toolCallId), ok: !ev.isError,
        output: Array.isArray(blocks) ? blocks.map((b: any) => text(b?.text)).filter(Boolean).join('\n') : '',
        ...(patch.length ? { patch } : {}),
      }]
    }
  }
  return []
}

// ---- The backend ----

export function piArgs(req: SendRequest, gateFile: string): string[] {
  return [
    '--mode', 'rpc',
    '--session-id', req.sessionId, // creates the conversation the first time, continues it afterwards
    '--no-approve', // never load extensions or settings that the repository itself supplies
    '--extension', gateFile,
    '--append-system-prompt', systemPromptFor(req),
    ...(req.model ? ['--model', req.model] : []),
    ...(req.effort ? ['--thinking', req.effort] : []),
  ]
}

const run = (bin: string, args: string[]): Promise<{ err: ExecFileException | null; out: string }> =>
  new Promise((resolve) => {
    execFile(...command(bin, args), { timeout: 20000, env: { ...piEnv(undefined, undefined), PI_OFFLINE: '1' } }, (err, stdout, stderr) => resolve({ err, out: `${stdout}\n${stderr}` }))
  })

const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/**
 * The models of pi's `get_available_models` answer, as `provider/id`. Its `thinkingLevelMap` hides a level with null,
 * and `xhigh` and `max` are only offered when the map names them. Pure.
 */
export function modelsFromPi(data: any): AgentModel[] {
  if (!Array.isArray(data?.models)) return []
  return data.models.flatMap((m: any): AgentModel[] => {
    if (!text(m?.id) || !text(m?.provider)) return []
    const map = m.thinkingLevelMap ?? {}
    const efforts = m.reasoning ? THINKING.filter((l) => map[l] !== null && (l === 'xhigh' || l === 'max' ? typeof map[l] === 'string' : true)) : []
    return [{ id: `${m.provider}/${m.id}`, efforts }]
  })
}

/** Asks a throwaway `pi --mode rpc` for its models; no prompt is sent. */
function listPiModels(timeoutMs = 20000): Promise<AgentModel[]> {
  return new Promise((resolve) => {
    let buf = ''
    const decoder = new StringDecoder('utf8')
    const child = spawn(...command(resolvePi() ?? 'pi', ['--mode', 'rpc', '--no-session', '--no-approve']), { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'ignore'], env: piEnv(undefined, undefined) })
    const finish = (models: AgentModel[]) => {
      clearTimeout(timer)
      child.kill()
      resolve(models)
    }
    const timer = setTimeout(() => finish([]), timeoutMs)
    child.on('error', () => finish([]))
    child.on('close', () => finish([]))
    child.stdin.on('error', () => { /* exited early */ })
    child.stdout.on('data', (chunk: Buffer) => {
      buf += decoder.write(chunk)
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        try {
          const ev = JSON.parse(line)
          if (ev?.type === 'response' && ev.command === 'get_available_models') finish(modelsFromPi(ev.data))
        } catch { /* not JSON */ }
      }
    })
    child.stdin.write(JSON.stringify({ id: 'models', type: 'get_available_models' }) + '\n')
  })
}

/** How long pi has to finish up after being told to stop, before it is killed. */
const KILL_AFTER_MS = 3000

/** Runs one `pi --mode rpc` process per prompt, continuing the task's conversation by its session id. */
export class PiBackend implements AgentBackend {
  readonly id = 'pi'
  readonly label = HARNESSES.pi.label
  readonly capabilities = HARNESSES.pi.capabilities

  listModels(): Promise<AgentModel[]> { return listPiModels() }

  async check(): Promise<BackendCheck> {
    const bin = resolvePi() ?? 'pi'
    if ((await run(bin, ['--version'])).err?.code === 'ENOENT') return { ok: false, problem: 'missing' }
    // With no provider set up, pi has no models to offer.
    return /no models available/i.test((await run(bin, ['--list-models'])).out) ? { ok: false, problem: 'signed-out' } : { ok: true }
  }

  start(req: SendRequest, ctx: BackendContext): BackendRun {
    const state = newPiState()
    const approval = ctx.broker?.beginDirectRun(ctx.taskId, req.allowRules)
    // Written out per run because pi cannot read a file from inside the packaged app.
    const gateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuska-pi-'))
    const gateFile = path.join(gateDir, 'tuska-gate.js')
    safeWrite(gateFile, GATE_SOURCE)

    const child = spawn(...command(resolvePi() ?? 'pi', piArgs(req, gateFile)), { cwd: req.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: piEnv(req.devPort, ctx.portGuardPath) })
    guardAgainstOrphans(child)

    let buf = ''
    let stderr = ''
    let exited = false
    let gated = false
    let stopped = false
    let prompted = false
    /** Messages sent mid-run that pi has not yet acknowledged, by request id. */
    const steering = new Map<string, (taken: boolean) => void>()
    let steers = 0
    let killer: NodeJS.Timeout | undefined
    const send = (o: object) => { if (child.stdin.writable) child.stdin.write(JSON.stringify(o) + '\n') }
    /** Closes stdin, which asks pi to shut down, and kills it if it does not. */
    const close = () => {
      if (child.stdin.writableEnded) return
      child.stdin.end()
      killer = setTimeout(() => stopAgent(child, 'SIGKILL'), KILL_AFTER_MS)
    }
    const settle = (error?: string) => {
      if (!state.resultSent) ctx.emit(piResult(state, error ?? state.error))
      close()
    }
    const finish = (code: number | null, message: string) => {
      if (exited) return
      exited = true
      clearTimeout(killer)
      for (const done of steering.values()) done(false)
      approval?.end()
      safeRm(gateDir)
      ctx.exit(code, message)
    }

    const handle = (ev: any) => {
      if (stopped) return
      if (ev.type === 'extension_ui_request') {
        if (ev.method === 'notify') {
          if (ev.message === GATE_READY) gated = true
          else if (text(ev.message) === `${UI}show_diff`) ctx.emit({ type: 'ui_request', action: 'show_diff' })
          else if (text(ev.message).trim()) ctx.emit({ type: 'text', text: ev.message })
        } else if (ev.method === 'select' && text(ev.title).startsWith(GATE)) {
          let call: { tool?: unknown; input?: unknown } = {}
          try { call = JSON.parse(ev.title.slice(GATE.length)) } catch { /* decided as an unknown tool */ }
          void decideTool(req.cwd, text(call.tool), call.input, approval, state).then((value) => send({ type: 'extension_ui_response', id: ev.id, value }))
        } else if (['select', 'confirm', 'input', 'editor'].includes(ev.method)) {
          send({ type: 'extension_ui_response', id: ev.id, cancelled: true }) // one of the user's own extensions: there is nowhere to show it
        }
      } else if (ev.type === 'response') {
        if (ev.command === 'steer') {
          steering.get(ev.id)?.(!!ev.success)
          steering.delete(ev.id)
        } else if (ev.command === 'get_state') {
          if (!gated) return settle(NO_GATE)
          const model = ev.data?.model
          ctx.emit({ type: 'session', model: model && model.id !== 'unknown' ? `${model.provider}/${model.id}` : '', cwd: req.cwd, toolCount: 0 })
          prompted = true
          send({ id: 'prompt', type: 'prompt', message: req.prompt, ...(req.images?.length ? { images: req.images.map((i) => ({ type: 'image', data: i.data, mimeType: i.mediaType })) } : {}) })
        } else if (ev.command === 'prompt') {
          if (!ev.success) settle(text(ev.error) || 'pi refused the prompt')
          else if (ev.data?.disposition === 'handled') settle() // a command of pi's own: no model run follows
        }
      } else if (ev.type === 'agent_settled') {
        for (const done of steering.values()) done(false) // too late: it was not taken into this run
        steering.clear()
        settle()
      } else {
        for (const e of translatePiEvent(ev, state)) ctx.emit(e)
      }
    }

    // Split on LF only, as pi's protocol requires (readline would also split inside JSON strings).
    const decoder = new StringDecoder('utf8')
    child.stdout.on('data', (chunk: Buffer) => {
      buf += decoder.write(chunk)
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        let ev: any
        try { ev = JSON.parse(line) } catch { continue /* ignore non-JSON output */ }
        if (ev) handle(ev)
      }
    })
    child.stderr.on('data', (c: Buffer) => { stderr = (stderr + c.toString('utf8')).slice(-2000) })
    child.stdin.on('error', () => { /* process exited early; reported via close/error */ })
    child.on('error', (e) => finish(-1, (e as NodeJS.ErrnoException).code === 'ENOENT' ? PI_MISSING : e.message))
    child.on('close', (code) => {
      const why = stderr.replace(/^Warning: No project session found with id .*$\n?/m, '')
      finish(code, !state.resultSent && code !== 0 ? explain(why) : why)
    })

    send({ id: 'state', type: 'get_state' })
    return {
      steer: (message, images) => new Promise<boolean>((resolve) => {
        if (!prompted || stopped || state.resultSent || !child.stdin.writable) return resolve(false)
        const id = `steer-${++steers}`
        steering.set(id, resolve)
        send({ id, type: 'steer', message, ...(images?.length ? { images: images.map((i) => ({ type: 'image', data: i.data, mimeType: i.mediaType })) } : {}) })
      }),
      interrupt: () => {
        stopped = true
        send({ type: 'abort' }) // so that pi stops any command it is running
        approval?.end()
        close()
      },
    }
  }
}
