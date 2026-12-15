import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HARNESSES, summarizeInput, type AgentEvent, type ExtraUsage, type AgentTokens } from '../agentEvents'
import { command, desktopClaude, resolveBinary } from '../bin'
import { readCommandDescriptions, readDefaultEffort } from '../commands'
import { buildEnv } from '../env'
import { devServerEnv, guardAgainstOrphans, stopAgent } from '../setup'
import { runInTerminal } from '../tools'
import { systemPromptFor } from './prompt'
import { gitlabNote, gitlabReposOf } from '../agentGitLab'
import type { AgentBackend, BackendCheck, BackendContext, BackendRun, SendRequest } from './types'

// ---- Environment and command line ----

/**
 * What Claude Code (and so every command it runs) gets: the agent allow-list from env.ts, this task's dev-server port, and
 * the dev-server port. CLAUDE_CODE_SUBPROCESS_ENV_SCRUB is always removed: when it is set, Claude Code forces its permission
 * mode back to `default`, so `auto` stops working and every action asks (it can be inherited from a launching Claude session).
 */
export function agentEnv(devPort: number | undefined, guardPath: string | undefined, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const base = buildEnv('agent', source)
  delete base.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB
  // TUSKA=1 tells the agent (and the commands it runs) that it is inside the app, whose own tools it then has (approvals.ts).
  return { ...base, TUSKA: '1', ...(devPort ? devServerEnv(devPort, guardPath, base) : {}) }
}

export function resolveClaude(): string {
  // Windows would search PATH itself for a bare `claude` and could start the desktop app's alias (see resolveBinary),
  // so when nothing was found name the usual install path instead: it fails cleanly as "not found".
  const missing = process.platform === 'win32' ? path.join(os.homedir(), '.local', 'bin', 'claude.exe') : 'claude'
  return process.env.CLAUDE_BIN ?? resolveBinary('claude') ?? desktopClaude() ?? missing
}

export type ClaudeCheck = BackendCheck

/** Reads `claude auth status` output: only an explicit `loggedIn: false` counts as signed out, so an unfamiliar CLI never false-alarms. */
export function parseAuthStatus(stdout: string): ClaudeCheck {
  try {
    return JSON.parse(stdout)?.loggedIn === false ? { ok: false, problem: 'signed-out' } : { ok: true }
  } catch { return { ok: true } }
}

function run(bin: string, args: string[]): Promise<{ err: { code?: string | number } | null; stdout: string }> {
  return new Promise((resolve) => {
    execFile(...command(bin, args), { timeout: 15000, env: agentEnv(undefined, undefined) }, (err, stdout) => resolve({ err, stdout: String(stdout ?? '') }))
  })
}

/** Opens a terminal that takes the user through signing in. */
export function signInClaude(): Promise<void> {
  return runInTerminal(resolveClaude(), ['auth', 'login'], agentEnv(undefined, undefined))
}

/** Is the `claude` CLI installed, and signed in? Used at startup to warn before the first prompt fails. */
export async function checkClaude(): Promise<ClaudeCheck> {
  const bin = resolveClaude()
  const v = await run(bin, ['--version'])
  if (v.err?.code === 'ENOENT') return { ok: false, problem: 'missing' }
  // `auth status` exits non-zero when signed out but still prints the JSON, so read stdout whatever the exit code.
  return parseAuthStatus((await run(bin, ['auth', 'status'])).stdout)
}

/**
 * How the agent decides whether it may run a tool without asking. Default `auto`: a classifier approves benign
 * actions on its own (so e.g. `gh issue view` just runs) and the user isn't asked. Override with
 * TUSKA_PERMISSION_MODE=acceptEdits to get the stricter behaviour where only edits and a short list of
 * read-only commands run unprompted and everything else goes to the approval card. `bypassPermissions` is
 * deliberately not selectable.
 */
const PERMISSION_MODES = ['auto', 'acceptEdits', 'manual', 'plan', 'dontAsk']
export function permissionMode(env: NodeJS.ProcessEnv = process.env): string {
  const m = env.TUSKA_PERMISSION_MODE
  return m && PERMISSION_MODES.includes(m) ? m : 'auto'
}

/**
 * Keeps a cloned repository's own Claude Code configuration from running. `claude -p` never shows a trust dialog, so a
 * repository's `.claude/settings.json` hooks (and `.mcp.json` servers it switches on) would run commands on the user's
 * machine as soon as any agent starts in the checkout. Reading settings from the user's own files only stops that, while
 * the repository's CLAUDE.md still applies and the user's own MCP servers still load. Its `permissions.allow` rules
 * are already ignored by Claude Code in a workspace the user has not trusted.
 *
 * TUSKA_TRUST_PROJECT_CONFIG=1 turns this off, for people who rely on their projects' own hooks and settings and trust
 * every repository they add.
 */
export function projectConfigArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  return env.TUSKA_TRUST_PROJECT_CONFIG === '1' ? [] : ['--setting-sources', 'user']
}

/** Hosts the sandboxed agent may reach: git hosting and the usual package registries. More via TUSKA_SANDBOX_DOMAINS. */
const SANDBOX_DOMAINS = [
  'github.com', '*.github.com', '*.githubusercontent.com', 'gitlab.com', 'bitbucket.org',
  'registry.npmjs.org', '*.npmjs.org', 'registry.yarnpkg.com', 'pypi.org', 'files.pythonhosted.org', 'crates.io', 'static.crates.io', 'proxy.golang.org',
]
/** Folders holding credentials, which a sandboxed command may not read. */
const SANDBOX_DENY_READ = ['~/.ssh', '~/.aws', '~/.gnupg', '~/.config/gh', '~/.netrc', '~/.npmrc', '~/.docker/config.json']

/**
 * TUSKA_SANDBOX=1 runs the agent's shell commands inside Claude Code's own OS sandbox (Seatbelt on macOS, bubblewrap on
 * Linux/WSL2): they can write only inside the task's checkout and the temp folder, cannot read credential folders, and can
 * reach only the hosts above (plus TUSKA_SANDBOX_DOMAINS, comma-separated). `git` and `gh` stay outside it because they
 * need the user's ssh and gh credentials to push. It covers the agent's shell commands only, not Claude's file tools, MCP
 * servers or hooks, nor the dependency installs and dev servers the app starts itself. Off by default: it can break
 * tools that write elsewhere (global caches) or reach other hosts. If it cannot start, the run fails rather than going
 * unsandboxed.
 */
export function sandboxArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.TUSKA_SANDBOX !== '1') return []
  const extra = (env.TUSKA_SANDBOX_DOMAINS ?? '').split(',').map((d) => d.trim()).filter(Boolean)
  return ['--settings', JSON.stringify({
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      excludedCommands: ['git *', 'gh *'],
      network: { allowedDomains: [...SANDBOX_DOMAINS, ...extra], allowLocalBinding: true },
      filesystem: { denyRead: SANDBOX_DENY_READ },
    },
  })]
}

/** True if Claude already has a saved session with this id (so it must be resumed, not created again). */
export function sessionExists(sessionId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const root = path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects')
  try {
    return fs.readdirSync(root).some((d) => fs.existsSync(path.join(root, d, `${sessionId}.jsonl`)))
  } catch { return false }
}

// ---- Translating Claude's stream-json into AgentEvents ----

const MAX_OUTPUT = 20000
const clip = (s: string) => (s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}\n… (${s.length - MAX_OUTPUT} more characters)` : s)

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((b) => (b?.type === 'text' ? b.text : '')).filter(Boolean).join('\n')
  return ''
}

/** Flattens an Edit result's structuredPatch hunks into diff lines. */
function flattenPatch(result: any): string[] | undefined {
  const hunks = result?.structuredPatch
  if (!Array.isArray(hunks) || !hunks.length) return undefined
  const out: string[] = []
  for (const h of hunks) {
    out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`)
    out.push(...(h.lines ?? []))
  }
  return out
}

/** Sums Claude's per-model usage map (modelUsage-style) into one cost and token count. */
function sumModelUsage(map: any): { costUsd: number; tokens: AgentTokens } | undefined {
  const models = map && typeof map === 'object' ? Object.values<any>(map) : []
  if (!models.length) return undefined
  const t: AgentTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  let costUsd = 0
  for (const m of models) {
    costUsd += m.costUSD ?? 0
    t.input += m.inputTokens ?? 0
    t.output += m.outputTokens ?? 0
    t.cacheRead += m.cacheReadInputTokens ?? 0
    t.cacheWrite += m.cacheCreationInputTokens ?? 0
  }
  return { costUsd, tokens: t }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function quotaWindow(x: any): { utilization: number; resetsAt: number } | undefined {
  return finite(x?.utilization) && finite(x?.resetsAt) ? { utilization: x.utilization, resetsAt: x.resetsAt } : undefined
}

/** The report's `extra_usage`, whose amounts are in the currency's minor units (cents). Undefined if unreadable. */
function extraUsage(x: any): ExtraUsage | null | undefined {
  if (x?.is_enabled === false) return null
  if (x?.is_enabled !== true || !finite(x.used_credits)) return undefined
  let currency = 'USD'
  let digits = 2
  try {
    digits = new Intl.NumberFormat('en', { style: 'currency', currency: x.currency }).resolvedOptions().maximumFractionDigits ?? 2
    currency = x.currency
  } catch { /* no usable currency code: take it as dollars */ }
  const units = (v: number) => v / 10 ** digits
  return { used: units(x.used_credits), limit: finite(x.monthly_limit) ? units(x.monthly_limit) : undefined, currency }
}

/**
 * Reads the output of `claude -p /usage --output-format stream-json`: the account's 5-hour ("session") and 7-day
 * ("weekly_all") utilisation in whole percent, with when each resets, plus any one-model weekly limits ("weekly_scoped")
 * and the usage credits, as a quota event. Pure.
 */
export function quotaFromUsageOutput(stdout: string): AgentEvent[] {
  for (const line of stdout.split('\n')) {
    if (!line.includes('"usage_report"')) continue
    let rateLimits: any
    try { rateLimits = JSON.parse(line)?.usage_report?.rate_limits } catch { continue }
    const limits = rateLimits?.limits
    if (!Array.isArray(limits)) continue
    const read = (l: any) => {
      const resetsAt = Date.parse(String(l?.resets_at ?? '')) / 1000
      return finite(l?.percent) && finite(resetsAt) ? { utilization: Math.min(1, Math.max(0, l.percent / 100)), resetsAt } : undefined
    }
    const win = (kind: string) => read(limits.find((x: any) => x?.kind === kind))
    const fiveHour = win('session')
    const sevenDay = win('weekly_all')
    const modelWeeks = limits.flatMap((l: any) => {
      const model = l?.scope?.model?.display_name
      const w = l?.kind === 'weekly_scoped' && typeof model === 'string' && model ? read(l) : undefined
      return w ? [{ model: model as string, ...w }] : []
    })
    const extra = extraUsage(rateLimits.extra_usage)
    return fiveHour || sevenDay || modelWeeks.length || extra ? [{ type: 'quota', fiveHour, sevenDay, modelWeeks, ...(extra !== undefined && { extraUsage: extra }) }] : []
  }
  return []
}

/** Asks the CLI's own `/usage` command for the account's windows. It spends no tokens; nothing at all if Claude is not installed or signed in. */
export async function probeClaudeUsage(): Promise<AgentEvent[]> {
  try {
    const bin = resolveClaude()
    const { err, stdout } = await new Promise<{ err: { code?: string | number } | null; stdout: string }>((resolve) => {
      execFile(...command(bin, ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence']), { timeout: 20000, cwd: os.tmpdir(), maxBuffer: 8 * 1024 * 1024, env: agentEnv(undefined, undefined) }, (err, out) => resolve({ err, stdout: String(out ?? '') }))
    })
    return err?.code === 'ENOENT' ? [] : quotaFromUsageOutput(stdout)
  } catch { return [] }
}

/**
 * What a reply's token counts say about the prompt cache, if it touched it at all. The lifetime is read from the names
 * of the counts (`ephemeral_5m_input_tokens`, `ephemeral_1h_input_tokens`), so a new one needs no change here.
 */
function cacheUse(message: any): AgentEvent | undefined {
  const usage = message?.usage
  const count = (v: unknown) => (typeof v === 'number' && v > 0 ? v : 0)
  const read = count(usage?.cache_read_input_tokens)
  const breakdown = Object.entries(usage?.cache_creation ?? {}).filter(([, v]) => count(v))
  const lifetimes = breakdown.map(([name]) => {
    const m = /^ephemeral_(\d+)([mh])_input_tokens$/.exec(name)
    return m ? Number(m[1]) * (m[2] === 'h' ? 60 : 1) * 60_000 : 0
  })
  const written = count(usage?.cache_creation_input_tokens) || breakdown.reduce((n, [, v]) => n + count(v), 0)
  if (typeof message?.id !== 'string' || !(read || written)) return undefined
  // Something written for a length of time we cannot tell: better to say nothing about expiry than to guess.
  const unknown = written > 0 && (!lifetimes.length || lifetimes.some((ms) => !ms))
  return {
    type: 'cache', messageId: message.id, read, written,
    model: typeof message.model === 'string' ? message.model : undefined,
    lifetimeMs: unknown ? null : written ? Math.max(...lifetimes) : undefined,
    unknownFields: unknown ? breakdown.map(([name]) => name) : undefined,
  }
}

/**
 * Translates one raw Claude `stream-json` event into the harness-neutral events it stands for (none, for the kinds the
 * interface has no use for). Pure.
 */
export function translateClaudeEvent(ev: any): AgentEvent[] {
  const parentId: string | undefined = ev?.parent_tool_use_id ?? undefined
  switch (ev?.type) {
    case 'system': {
      // Includes a command moved to the background because it overran its time limit, which no tool call announces.
      if (ev.subtype === 'background_tasks_changed' && Array.isArray(ev.tasks)) return [{ type: 'background', ids: ev.tasks.map((t: any) => String(t?.task_id)) }]
      if (ev.subtype === 'compact_boundary') return [{ type: 'compacted' }]
      if (ev.subtype !== 'init') return []
      const names = Array.isArray(ev.slash_commands) ? ev.slash_commands.filter((n: unknown): n is string => typeof n === 'string') : undefined
      return [{
        type: 'session',
        model: String(ev.model ?? ''),
        cwd: String(ev.cwd ?? ''),
        toolCount: ev.tools?.length ?? 0,
        permissionMode: typeof ev.permissionMode === 'string' ? ev.permissionMode : undefined,
        defaultEffort: typeof ev.default_effort === 'string' ? ev.default_effort : undefined,
        commands: names && {
          names,
          hidden: Array.isArray(ev.terminal_slash_commands) ? ev.terminal_slash_commands.filter((n: unknown): n is string => typeof n === 'string') : undefined,
          descriptions: ev.command_descriptions && typeof ev.command_descriptions === 'object' ? ev.command_descriptions : undefined,
        },
      }]
    }
    case 'rate_limit_event': {
      const w = ev.rate_limit_info?.unifiedWindows
      const fiveHour = quotaWindow(w?.five_hour)
      const sevenDay = quotaWindow(w?.seven_day)
      const out: AgentEvent[] = fiveHour || sevenDay ? [{ type: 'quota', fiveHour, sevenDay }] : []
      // Usage past the plan's allowance is billed as extra (credits); the CLI says so on the same event.
      const info = ev.rate_limit_info
      if (info?.isUsingOverage === true || info?.overageStatus === 'allowed' && info?.status === 'rejected') out.push({ type: 'allowance', harness: 'claude', windows: [], overage: true })
      else if (info?.isUsingOverage === false) out.push({ type: 'allowance', harness: 'claude', windows: [], overage: false })
      return out
    }
    case 'assistant': {
      const out: AgentEvent[] = []
      // Whatever the CLI prints is not to be trusted to have this shape: a stray null or string must not cost the line's other events.
      for (const block of Array.isArray(ev.message?.content) ? ev.message.content : []) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) out.push({ type: 'text', text: block.text, parentId })
        else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) out.push({ type: 'thinking', text: block.thinking, parentId })
        else if (block.type === 'tool_use') out.push({ type: 'tool_start', id: block.id, name: block.name, input: block.input ?? {}, parentId })
      }
      const cache = parentId ? undefined : cacheUse(ev.message)
      if (cache) out.push(cache)
      return out
    }
    case 'user': {
      const blocks = (Array.isArray(ev.message?.content) ? ev.message.content : []).filter((b: any) => b?.type === 'tool_result')
      return blocks.map((b: any): AgentEvent => ({
        type: 'tool_end',
        id: b.tool_use_id,
        ok: !b.is_error,
        output: clip(resultText(b.content)),
        // The structured result belongs to a single tool call; only trust it when unambiguous.
        patch: blocks.length === 1 ? flattenPatch(ev.tool_use_result) : undefined,
      }))
    }
    case 'result': {
      // `total_cost_usd` is cumulative for the whole (resumed) session; the per-prompt figure is in `model_usage_since_last_result`.
      const perPrompt = sumModelUsage(ev.model_usage_since_last_result)
      return [{
        type: 'result',
        ok: !ev.is_error,
        durationMs: ev.duration_ms ?? 0,
        turns: ev.num_turns ?? 0,
        costUsd: perPrompt?.costUsd,
        totalCostUsd: finite(ev.total_cost_usd) ? ev.total_cost_usd : undefined,
        tokens: perPrompt?.tokens,
        denials: (Array.isArray(ev.permission_denials) ? ev.permission_denials : []).map((d: any) => ({ tool: String(d?.tool_name), detail: summarizeInput(d?.tool_input) })),
        error: ev.is_error ? String(ev.result ?? 'The agent reported an error') : undefined,
      }]
    }
    case 'prompt_suggestion': {
      const text = typeof ev.suggestion === 'string' ? ev.suggestion.trim() : ''
      return text ? [{ type: 'suggestion', text }] : []
    }
  }
  return []
}

// ---- The backend ----

/** What a read-only session may do: look at files and read git history. Anything else is refused outright (dontAsk). */
const READ_ONLY_TOOLS = ['Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git status:*)', 'Bash(git blame:*)', 'Read', 'Grep', 'Glob']

/** A message as the one line of `--input-format stream-json` that carries it (any images come first, then the text). */
export function streamJsonPrompt(prompt: string, images: { mediaType: string; data: string }[]): string {
  const content = [...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })), { type: 'text', text: prompt }]
  return JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n'
}

/** Runs one `claude -p` process per prompt, chained into a single conversation via session id. */
export class ClaudeBackend implements AgentBackend {
  readonly id = 'claude'
  readonly label = HARNESSES.claude.label
  readonly capabilities = HARNESSES.claude.capabilities

  check(): Promise<BackendCheck> { return checkClaude() }
  probeUsage(): Promise<AgentEvent[]> { return probeClaudeUsage() }

  start(req: SendRequest, ctx: BackendContext): BackendRun {
    // The task's GitLab projects, when it has any: the agent may read them through the app's own sign-in (agentGitLab.ts).
    const gitlabRepos = !req.readOnly && ctx.broker?.ready ? gitlabReposOf(req.cwd) : []
    const args = [
      '-p',
      '--input-format', 'stream-json', // stdin stays open while it works, for messages sent mid-run
      '--output-format', 'stream-json',
      '--verbose',
      ...(req.readOnly ? ['--tools', 'Bash,Read,Grep,Glob', '--allowedTools', ...READ_ONLY_TOOLS, '--permission-mode', 'dontAsk'] : ['--permission-mode', permissionMode()]),
      ...projectConfigArgs(),
      ...sandboxArgs(),
      ...(req.model ? ['--model', req.model] : []),
      ...(req.effort ? ['--effort', req.effort] : []),
      // A predicted next prompt after each reply, for the prompt box (the Engage pane does not offer one).
      ...(req.readOnly ? [] : ['--prompt-suggestions', 'true']),
      '--append-system-prompt', [systemPromptFor(req), gitlabNote(gitlabRepos)].filter(Boolean).join('\n\n'),
      // The app's own record can be wrong (it may have missed events), so also trust what Claude has on disk.
      req.resume || sessionExists(req.sessionId) ? '--resume' : '--session-id', req.sessionId,
    ]
    // Without a broker, anything needing approval is simply denied (the headless default).
    const approval = !req.readOnly && ctx.broker?.ready ? ctx.broker.beginRun(ctx.taskId, req.allowRules, gitlabRepos) : undefined
    if (approval) args.push(...approval.args)
    const child = spawn(...command(resolveClaude(), args), { cwd: req.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: agentEnv(req.devPort, ctx.portGuardPath) })

    guardAgainstOrphans(child)
    let buf = ''
    let stderr = ''
    let exited = false
    let answered = false
    const finish = (code: number | null, text: string) => {
      if (exited) return
      exited = true
      approval?.end()
      ctx.exit(code, text)
    }
    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        try {
          const ev = JSON.parse(line)
          // The CLI lists "/" commands by name only; add the descriptions found in skill and command files.
          if (ev?.type === 'system' && ev.subtype === 'init' && Array.isArray(ev.slash_commands)) ev.command_descriptions = readCommandDescriptions(req.cwd)
          if (ev?.type === 'system' && ev.subtype === 'init') ev.default_effort = readDefaultEffort() // the CLI does not say which effort it runs at
          for (const e of translateClaudeEvent(ev)) ctx.emit(e)
          // Closing stdin once it has answered lets the process finish (after any background work and its suggestion).
          if (ev?.type === 'result') { answered = true; child.stdin.end() }
        } catch { /* ignore non-JSON output */ }
      }
    })
    child.stderr.on('data', (c: Buffer) => { stderr = (stderr + c.toString('utf8')).slice(-2000) })
    child.stdin.on('error', () => { /* process exited early; reported via close/error */ })
    child.on('error', (e) => finish(-1, e.message))
    child.on('close', (code) => finish(code, stderr))

    // Prompt goes via stdin so it can never be mistaken for a CLI flag.
    child.stdin.write(streamJsonPrompt(req.prompt, req.images ?? []))
    return {
      interrupt: () => { stopAgent(child) },
      steer: (prompt, images) => {
        if (answered || exited || !child.stdin.writable) return false
        child.stdin.write(streamJsonPrompt(prompt, images ?? []))
        return true
      },
    }
  }
}
