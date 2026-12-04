import { claudeDefaultEffort, claudeDefaultModel } from './settings'
import type { AgentState, ChatMessage, EffortEstimate, Task, TokenUsage } from './types'

const MAX_OUTPUT = 20000

const clip = (s: string) => (s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}\n… (${s.length - MAX_OUTPUT} more characters)` : s)

/** Short one-line description of a tool's input, e.g. the command or file path. */
export function summarizeInput(input: Record<string, unknown> | undefined): string {
  const v = input?.command ?? input?.file_path ?? input?.pattern ?? input?.path ?? input?.url ?? input?.query ?? input?.detail ?? ''
  return String(v)
}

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
function sumModelUsage(map: any): { costUsd: number; tokens: TokenUsage } | undefined {
  const models = map && typeof map === 'object' ? Object.values<any>(map) : []
  if (!models.length) return undefined
  const t: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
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

export interface TaskMeta {
  state?: AgentState
  title?: string
  description?: string
}

// The body may not contain another opening tag: if the reply merely *mentions* "<task-meta>" in its prose and later has
// the real block, a plain lazy match would run from the mention to the real closing tag and swallow everything between.
const META_BLOCK = /<task-meta>((?:(?!<task-meta>)[\s\S])*?)<\/task-meta>/g
const STATES: AgentState[] = ['resolved', 'needs-input', 'incomplete']

/** Removes <task-meta> blocks from a reply and returns the last valid one. Malformed blocks are dropped silently. */
export function extractTaskMeta(text: string): { text: string; meta?: TaskMeta } {
  let meta: TaskMeta | undefined
  const stripped = text.replace(META_BLOCK, (_, json: string) => {
    try {
      const o = JSON.parse(json)
      const clean = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
      meta = {
        state: STATES.includes(o?.state) ? o.state : undefined,
        title: clean(o?.title, 80),
        description: clean(o?.description, 600),
      }
    } catch { /* ignore */ }
    return ''
  })
  return { text: stripped.trim(), meta }
}

const EFFORT_BLOCK = /<effort-estimate>((?:(?!<effort-estimate>)[\s\S])*?)<\/effort-estimate>/g
const DURATIONS: EffortEstimate['duration'][] = ['short', 'medium', 'long']

/**
 * Removes <effort-estimate> blocks from a reply and returns the last valid one: the agent's up-front guess at how long
 * the reply will take. Hidden from the chat like <task-meta>. Malformed blocks are dropped silently.
 */
export function extractEffortEstimate(text: string): { text: string; estimate?: EffortEstimate } {
  let estimate: EffortEstimate | undefined
  const stripped = text.replace(EFFORT_BLOCK, (_, json: string) => {
    try {
      const o = JSON.parse(json)
      if (DURATIONS.includes(o?.duration)) {
        const reason = typeof o.reason === 'string' && o.reason.trim() ? o.reason.trim().slice(0, 200) : undefined
        estimate = { duration: o.duration, reason }
      }
    } catch { /* ignore */ }
    return ''
  })
  return { text: stripped.trim(), estimate }
}

/** A short label from a prompt, used until the agent supplies a real title. */
export function provisionalTitle(prompt: string, max = 40): string {
  const line = prompt.trim().split('\n')[0].replace(/\s+/g, ' ')
  if (line.length <= max) return line
  const cut = line.slice(0, max)
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).trimEnd() + '…'
}

const VERIFICATION_HEADING = /^#{1,6}[ \t]*\**verification:?\**:?[ \t]*$/gim

/** Splits a reply into its body and a trailing "## Verification" section, if present. */
export function splitVerification(text: string): { body: string; verification?: string } {
  let cut = -1
  let after = 0
  for (const m of text.matchAll(VERIFICATION_HEADING)) {
    cut = m.index!
    after = m.index! + m[0].length
  }
  if (cut < 0) return { body: text }
  const verification = text.slice(after).trim()
  return { body: text.slice(0, cut).trim(), verification: verification || undefined }
}

/**
 * Replaces the raw failure text with advice when the cause is that the `claude` CLI is missing or not signed in
 * (the two things a new user is most likely to hit); anything else is passed through unchanged.
 */
export function friendlyAgentError(text: string): string {
  if (/\bENOENT\b|command not found|not recognized as an internal or external command/i.test(text) && /claude/i.test(text)) {
    return `Tuska could not find the \`claude\` command. Install Claude Code (https://docs.claude.com/en/docs/claude-code), or set CLAUDE_BIN to its full path, then send your prompt again.\n\n${text}`
  }
  if (/invalid api key|please run \/login|not logged in|authentication[_ ]?(error|failed)|failed to authenticate|oauth token has expired|\b401\b/i.test(text)) {
    return `Claude Code is not signed in. Run \`claude\` in a terminal and use /login (or set ANTHROPIC_API_KEY), then send your prompt again.\n\n${text}`
  }
  return text
}

export function fail(task: Task, text: string) {
  task.messages.push({ kind: 'error', text: friendlyAgentError(text) })
  task.status = 'error'
}

/**
 * Translates one raw Claude `stream-json` event (or our synthetic `process_exit`) into typed
 * transcript items and task status changes. Pure apart from mutating `task`.
 */
export function applyAgentEvent(task: Task, ev: any) {
  if (!ev) return
  if (ev.type !== 'process_exit') task.sessionStarted = true // the CLI has created the session
  const parentId: string | undefined = ev.parent_tool_use_id ?? undefined

  switch (ev.type) {
    case 'system': {
      if (ev.subtype !== 'init') break
      if (task.runModel === '' && typeof ev.model === 'string' && ev.model) claudeDefaultModel.value = ev.model // no model was asked for, so this is what Default means
      // Every prompt starts a new process and re-announces the session; only note it when it changes.
      if (task.runEffort === '') claudeDefaultEffort.value = typeof ev.default_effort === 'string' ? ev.default_effort : '' // no effort was asked for, so this is what Default means
      const last = [...task.messages].reverse().find((m) => m.kind === 'session')
      if (!last || (last.kind === 'session' && last.model !== ev.model)) {
        task.messages.push({ kind: 'session', model: String(ev.model ?? ''), toolCount: ev.tools?.length ?? 0, cwd: String(ev.cwd ?? ''), permissionMode: typeof ev.permissionMode === 'string' ? ev.permissionMode : undefined })
      }
      break
    }
    case 'assistant':
      for (const block of ev.message?.content ?? []) {
        if (block.type === 'text' && block.text?.trim()) {
          const { text: withoutEstimate, estimate } = extractEffortEstimate(block.text)
          if (estimate) task.effortEstimate = estimate
          const { text, meta } = extractTaskMeta(withoutEstimate)
          if (meta?.state) task.reportedState = meta.state
          if (meta?.title) task.title = meta.title
          if (meta?.description) task.description = meta.description
          const { body, verification } = splitVerification(text)
          if (body) task.messages.push({ kind: 'assistant', text: body })
          if (verification) task.messages.push({ kind: 'verification', text: verification })
        }
        else if (block.type === 'thinking' && block.thinking?.trim()) task.messages.push({ kind: 'thinking', text: block.thinking })
        else if (block.type === 'tool_use') {
          task.messages.push({ kind: 'tool', id: block.id, name: block.name, input: block.input ?? {}, status: 'running', parentId })
        }
      }
      break
    case 'user': {
      const blocks = (Array.isArray(ev.message?.content) ? ev.message.content : []).filter((b: any) => b.type === 'tool_result')
      for (const b of blocks) {
        const tool = [...task.messages].reverse().find((m): m is Extract<ChatMessage, { kind: 'tool' }> => m.kind === 'tool' && m.id === b.tool_use_id)
        if (!tool) continue
        tool.status = b.is_error ? 'error' : 'ok'
        tool.output = clip(resultText(b.content))
        // The structured result belongs to a single tool call; only trust it when unambiguous.
        if (blocks.length === 1) tool.patch = flattenPatch(ev.tool_use_result)
      }
      break
    }
    case 'result': {
      // `total_cost_usd` is cumulative for the whole (resumed) session, so it can't be summed.
      // The per-prompt figure is in `model_usage_since_last_result`; fall back to differencing totals.
      const totalCostUsd: number = ev.total_cost_usd ?? 0
      const prev = [...task.messages].reverse().find((m) => m.kind === 'summary')
      const perPrompt = sumModelUsage(ev.model_usage_since_last_result)
      const costUsd = perPrompt?.costUsd ?? Math.max(0, totalCostUsd - (prev?.kind === 'summary' ? prev.totalCostUsd : 0))
      task.messages.push({
        kind: 'summary',
        ok: !ev.is_error,
        durationMs: ev.duration_ms ?? 0,
        costUsd,
        totalCostUsd,
        tokens: perPrompt?.tokens,
        turns: ev.num_turns ?? 0,
        denials: (ev.permission_denials ?? []).map((d: any) => ({ tool: String(d.tool_name), detail: summarizeInput(d.tool_input) })),
      })
      if (ev.is_error) fail(task, String(ev.result ?? 'The agent reported an error'))
      else {
        // The agent's turn is over. If it says the original request is resolved the task is done (the user
        // can still come back with more); otherwise it's waiting for us.
        task.status = task.reportedState === 'resolved' ? 'done' : 'awaiting-input'
      }
      task.reportedState = undefined
      break
    }
    case 'approval_request':
      task.messages.push({ kind: 'approval', id: String(ev.id), toolName: String(ev.toolName), input: ev.input ?? {}, key: String(ev.key ?? ''), state: 'pending' })
      task.status = 'awaiting-input' // paused until the user decides
      break
    case 'process_exit':
      // Anything still waiting for an answer can never be answered now.
      for (const m of task.messages) if (m.kind === 'approval' && m.state === 'pending') m.state = 'cancelled'
      for (const m of task.messages) if (m.kind === 'note' && m.pending) { m.pending = false; m.text = 'The run ended before this was answered.' }
      if (ev.interrupted && task.status !== 'done') {
        // The user cut the run short on purpose: nothing failed, and the session is intact, so they can simply carry on.
        for (const m of task.messages) if (m.kind === 'tool' && m.status === 'running') m.status = 'error'
        task.messages.push({ kind: 'note', label: 'Interrupted', text: 'You interrupted the agent. Its work so far is kept: send another prompt to carry on.' })
        task.status = 'awaiting-input'
        task.reportedState = undefined
        break
      }
      // Exit without a `result` event means the run died abnormally.
      if (task.status === 'running') fail(task, ev.stderr?.trim() || `Agent exited unexpectedly (code ${ev.code})`)
      break
  }
}
