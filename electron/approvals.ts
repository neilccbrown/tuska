import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { safeRm, safeWrite } from './safeRm'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import type { Remote } from './detect'
import { agentGitLabGet, GITLAB_TOOL_NAME } from './agentGitLab'

/**
 * Lets the user approve or deny actions the agent isn't automatically allowed to take.
 *
 * `claude -p` can hand permission prompts to an MCP tool (`--permission-prompt-tool`). We run a tiny local
 * MCP server exposing that tool. When the agent wants to run, say, `gh issue view`, Claude calls our tool,
 * we surface the request to the UI, and the answer (allow/deny) goes back to Claude, which then continues.
 *
 * NOTE: the server name must not be "ide" (reserved by Claude Code for its own IDE integration).
 */
export const APPROVAL_SERVER = 'tuska'
export const APPROVAL_TOOL = `mcp__${APPROVAL_SERVER}__approve`
export const GITLAB_TOOL = `mcp__${APPROVAL_SERVER}__${GITLAB_TOOL_NAME}`
/** Asks the app to show the user the task's diff. Allowed without asking: it only opens a dialog in the user's own window. */
export const SHOW_DIFF_TOOL_NAME = 'show_diff'
export const SHOW_DIFF_TOOL = `mcp__${APPROVAL_SERVER}__${SHOW_DIFF_TOOL_NAME}`

/** The environment variable holding a UI-only run's token (see `beginUiRun`). */
export const UI_TOKEN_ENV = 'TUSKA_UI_TOKEN'

/** What the agent can ask the app to do to its own interface (the `ui_request` event). */
export type UiAction = 'show_diff'

export interface ApprovalRequest {
  id: string
  taskId: string
  toolName: string
  input: Record<string, unknown>
  /** Identifies "the same action" for remembered permissions. */
  key: string
}

/** The tool the agent uses to put multiple-choice questions to the user. It is answered, not merely allowed. */
export const QUESTION_TOOL = 'AskUserQuestion'

/** `answers` (for AskUserQuestion only) maps each question's text to the chosen option label(s), joined with ", ". */
export type Decision = { allow: true; remember?: boolean; answers?: Record<string, string> } | { allow: false; message?: string }

/** The input handed back to the agent when the user allows `toolName`: for a question, the original plus the user's answers. */
export function allowedInput(toolName: string, input: Record<string, unknown>, d: Decision): Record<string, unknown> {
  return toolName === QUESTION_TOOL && d.allow && d.answers ? { ...input, answers: d.answers } : input
}

/** Reads the `answers` of a decision from untrusted IPC/HTTP input: only string-to-string pairs survive. */
export function cleanAnswers(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const entries = Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string')
  return entries.length ? Object.fromEntries(entries) : undefined
}

/** Stable identity of an action: the tool plus its input, ignoring the free-text `description` Claude adds. */
export function approvalKey(toolName: string, input: Record<string, unknown>): string {
  const stable = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(stable)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'description').sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, stable(x)]))
    : v
  return `${toolName}\n${JSON.stringify(stable(input))}`
}

interface Run {
  taskId: string
  /** Actions the user already allowed for this task. */
  rules: Set<string>
  /** The GitLab projects the agent may read through the `gitlab_get` tool; none, and the tool is not offered. */
  gitlabRepos: Remote[]
  /** A run whose token only opens the diff (see `beginUiRun`): the approval tool is not offered to it. */
  uiOnly?: boolean
  /** Deletes the private folder holding this run's MCP config (and so its token). Safe to call more than once. */
  discardConfig(): void
}

export interface RunHandle {
  /** Extra CLI flags that wire this run to the broker. */
  args: string[]
  /** Call when the process exits: cancels anything still waiting. */
  end(): void
}

/** A run that asks for approval directly (an SDK callback) rather than through the MCP server. */
export interface DirectRun {
  /** Resolves with the user's decision, or straight away if the task already allows this action. */
  ask(toolName: string, input: Record<string, unknown>): Promise<Decision>
  /** Call when the run is over: cancels anything still waiting. */
  end(): void
}

export class ApprovalBroker {
  private runs = new Map<string, Run>() // auth token -> run
  private pending = new Map<string, { token: string; resolve: (d: Decision) => void }>()
  private server?: http.Server
  private port = 0

  constructor(private onRequest: (r: ApprovalRequest) => void, private onUi: (taskId: string, action: UiAction) => void = () => {}) {}

  get ready() {
    return this.port > 0
  }

  /** Listens on a random loopback port. Safe to call once at startup. */
  async start(): Promise<void> {
    if (this.server) return
    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500).end() })
    })
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve))
    this.port = (this.server.address() as { port: number }).port
  }

  stop() {
    for (const run of this.runs.values()) run.discardConfig()
    for (const [id, p] of this.pending) { p.resolve({ allow: false, message: 'The app is closing.' }); this.pending.delete(id) }
    this.server?.close()
    this.server = undefined
    this.port = 0
  }

  beginRun(taskId: string, rules: string[] = [], gitlabRepos: Remote[] = []): RunHandle {
    const token = randomBytes(24).toString('hex')
    // The token lives in a config file only the user can read (private folder, 0600), never in the environment and never
    // on the command line, because every command the agent runs inherits both of those. Claude reads the file once at
    // startup and keeps the token in its own memory; the file is deleted as soon as it first connects, so by the time any
    // tool the agent runs could look for it, it is gone.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuska-mcp-')) // created 0700
    const file = path.join(dir, 'mcp.json')
    safeWrite(file, JSON.stringify({
      mcpServers: { [APPROVAL_SERVER]: { type: 'http', url: `http://127.0.0.1:${this.port}/mcp`, headers: { Authorization: `Bearer ${token}` } } },
    }), { mode: 0o600 })
    const discardConfig = () => safeRm(dir)
    this.runs.set(token, { taskId, rules: new Set(rules), gitlabRepos, discardConfig })
    return {
      // Reading GitLab is allowed without asking: it is read-only and limited to the task's own project (agentGitLab.ts).
      args: ['--mcp-config', file, '--permission-prompt-tool', APPROVAL_TOOL, '--allowedTools', SHOW_DIFF_TOOL, ...(gitlabRepos.length ? ['--allowedTools', GITLAB_TOOL] : [])],
      end: () => {
        discardConfig()
        this.runs.delete(token)
        for (const [id, p] of this.pending) {
          if (p.token === token) { p.resolve({ allow: false, message: 'The run ended before this was answered.' }); this.pending.delete(id) }
        }
      },
    }
  }

  /**
   * For a harness that takes MCP servers but has no permission-prompt tool (Codex). Its token goes in an environment
   * variable the harness reads, because there is no private config file to put it in, so every command the agent runs
   * can see it. That is why it is scoped: it can open the diff in the user's window and do nothing else (no approvals,
   * no GitLab).
   */
  beginUiRun(taskId: string): { url: string; tokenEnv: string; token: string; end(): void } {
    const token = randomBytes(24).toString('hex')
    this.runs.set(token, { taskId, rules: new Set(), gitlabRepos: [], uiOnly: true, discardConfig: () => {} })
    return { url: `http://127.0.0.1:${this.port}/mcp`, tokenEnv: UI_TOKEN_ENV, token, end: () => { this.runs.delete(token) } }
  }

  /** For a harness that calls back into this process to ask permission (no MCP server involved). */
  beginDirectRun(taskId: string, rules: string[] = []): DirectRun {
    const token = randomBytes(24).toString('hex') // only names this run's pending requests; never a credential
    const run: Run = { taskId, rules: new Set(rules), gitlabRepos: [], discardConfig: () => {} }
    return {
      ask: (toolName, input) => this.ask(token, run, toolName, input),
      end: () => {
        for (const [id, p] of this.pending) {
          if (p.token === token) { p.resolve({ allow: false, message: 'The run ended before this was answered.' }); this.pending.delete(id) }
        }
      },
    }
  }

  /** Answers a pending request. Returns false if there is no such request (already answered or the run ended). */
  respond(id: string, decision: Decision): boolean {
    const p = this.pending.get(id)
    if (!p) return false
    this.pending.delete(id)
    p.resolve(decision)
    return true
  }

  private ask(token: string, run: Run, toolName: string, input: Record<string, unknown>): Promise<Decision> {
    const key = approvalKey(toolName, input)
    if (run.rules.has(key) && toolName !== QUESTION_TOOL) return Promise.resolve({ allow: true }) // a question is always put to the user
    const id = randomUUID()
    return new Promise((resolve) => {
      this.pending.set(id, {
        token,
        resolve: (d) => {
          if (d.allow && d.remember && toolName !== QUESTION_TOOL) run.rules.add(key) // later identical requests in this run need no prompt
          resolve(d)
        },
      })
      this.onRequest({ id, taskId: run.taskId, toolName, input, key })
    })
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')
    const token = m?.[1]
    const run = token ? this.runs.get(token) : undefined
    if (!token || !run) return void res.writeHead(401).end()
    run.discardConfig() // Claude has read its config by the time it connects; nothing needs the file any more
    if (req.method !== 'POST') return void res.writeHead(405).end() // no server-initiated streams needed

    let body = ''
    for await (const chunk of req) body += chunk
    // Stateless: a fresh MCP server per request is enough, since the only state lives in the broker.
    const server = new McpServer({ name: APPROVAL_SERVER, version: '1.0.0' })
    if (!run.uiOnly) server.registerTool(
      'approve',
      {
        description: 'Ask the user whether the agent may perform an action it is not already allowed to.',
        inputSchema: { tool_name: z.string(), input: z.record(z.string(), z.any()), tool_use_id: z.string().optional() },
      },
      async (args) => {
        const d = await this.ask(token, run, args.tool_name, args.input)
        const payload = d.allow
          ? { behavior: 'allow', updatedInput: allowedInput(args.tool_name, args.input, d) }
          : { behavior: 'deny', message: d.message ?? 'The user declined this action.' }
        return { content: [{ type: 'text' as const, text: JSON.stringify(payload) }] }
      },
    )
    server.registerTool(
      SHOW_DIFF_TOOL_NAME,
      { description: 'Open the diff of this task\'s changes in the Tuska window the user is looking at. Use it when the user asks to see what changed, or to point them at your changes.' },
      async () => {
        this.onUi(run.taskId, 'show_diff')
        return { content: [{ type: 'text' as const, text: 'The diff is now open in the user\'s window.' }] }
      },
    )
    if (run.gitlabRepos.length) {
      server.registerTool(
        GITLAB_TOOL_NAME,
        {
          description: 'Read from this project\'s GitLab (issues, merge requests, pipelines, jobs and their logs, commits, repository files) using the user\'s own sign-in. GET only. `path` is the API path after /api/v4/, with the project path URL-encoded as one segment, e.g. projects/group%2Fproject/jobs/123/trace.',
          inputSchema: { path: z.string() },
        },
        async ({ path: p }) => {
          const r = await agentGitLabGet(run.gitlabRepos, p)
          return { content: [{ type: 'text' as const, text: r.text }], ...(r.isError ? { isError: true } : {}) }
        },
      )
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => { void transport.close(); void server.close() })
    await server.connect(transport)
    await transport.handleRequest(req, res, JSON.parse(body))
  }
}
