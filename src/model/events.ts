import { HARNESSES, summarizeInput, type AgentEvent } from '../../electron/agentEvents'
import { harnessOf } from './harness'
import { claudeDefaultEffort, claudeDefaultModel } from './settings'
import type { AgentState, ChatMessage, EffortEstimate, ReviewDraft, Task } from './types'

export { summarizeInput }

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

const REVIEW_BLOCK = /<review-comments>((?:(?!<review-comments>)[\s\S])*?)<\/review-comments>/g
const MAX_REVIEW_COMMENTS = 100

/**
 * Removes <review-comments> blocks from a reply and returns the last valid one: the comments the agent proposes on a pull
 * request, for the user to file as a draft review. Hidden from the chat like <task-meta>. Malformed blocks are dropped
 * silently, and so is any comment without a file, a line and some text.
 */
export function extractReviewComments(text: string): { text: string; review?: Pick<ReviewDraft, 'summary' | 'comments'> } {
  let review: Pick<ReviewDraft, 'summary' | 'comments'> | undefined
  const stripped = text.replace(REVIEW_BLOCK, (_, json: string) => {
    try {
      const o = JSON.parse(json)
      const comments = (Array.isArray(o?.comments) ? o.comments : [])
        .filter((c: any) => c && typeof c.path === 'string' && c.path.trim() && Number.isInteger(c.line) && c.line >= 1 && typeof c.body === 'string' && c.body.trim())
        .slice(0, MAX_REVIEW_COMMENTS)
        .map((c: any) => ({ path: c.path.trim(), line: c.line, side: c.side === 'LEFT' ? 'LEFT' : 'RIGHT', body: c.body.trim().slice(0, 10_000) }))
      const summary = typeof o?.summary === 'string' && o.summary.trim() ? o.summary.trim().slice(0, 20_000) : undefined
      if (summary || comments.length) review = { summary, comments }
    } catch { /* ignore */ }
    return ''
  })
  return { text: stripped.trim(), review }
}

/**
 * True for a tool call that carries on after it returns, and whose completion makes the harness wake the agent to write
 * more: a background command or sub-agent, or a monitor.
 */
export function startsBackgroundWork(name: string, input: Record<string, unknown> | undefined): boolean {
  if (name === 'Bash' || name === 'Agent' || name === 'Task') return input?.run_in_background === true
  return name === 'Monitor'
}

/** True if something will wake the agent after its turn ends. */
const awaitsWork = (task: Task) => !!(task.background?.length || task.backgroundCalls?.length || task.wakeup)

/** Forgets everything the run was waiting on: its process is gone, or being replaced. */
export function clearBackground(task: Task) {
  task.background = task.backgroundCalls = task.wakeup = undefined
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

/** How the agents word a run that failed for want of a sign-in (or because one has expired). */
const SIGN_IN_FAILURE = /invalid api key|please run \/login|not logged in|not signed in|authentication[_ ]?(error|failed)|failed to authenticate|oauth token has expired|\b401\b/i

export const needsSignIn = (error: string) => SIGN_IN_FAILURE.test(error)

/**
 * Replaces the raw failure text with advice when the cause is that the `claude` CLI is missing or not signed in
 * (the two things a new user is most likely to hit); anything else is passed through unchanged.
 */
export function friendlyAgentError(text: string): string {
  if (/\bENOENT\b|command not found|not recognized as an internal or external command/i.test(text) && /claude/i.test(text)) {
    return `Tuska could not find the \`claude\` command. Install Claude Code (${HARNESSES.claude.installUrl}), or set CLAUDE_BIN to its full path, then send your prompt again.\n\n${text}`
  }
  if (needsSignIn(text)) {
    return `Claude Code is not signed in. Run \`claude\` in a terminal and use /login (or set ANTHROPIC_API_KEY), then send your prompt again.\n\n${text}`
  }
  return text
}

export function fail(task: Task, text: string) {
  // The advice is about the Claude CLI; another agent's own message is shown as it is.
  task.messages.push({ kind: 'error', text: harnessOf(task) === 'claude' ? friendlyAgentError(text) : text })
  task.status = 'error'
}

/** A new burst of agent output after the turn ended means something woke the agent; other things may still be going. */
function resumeFromBackground(task: Task) {
  if (task.status !== 'background') return
  task.status = 'running'
  task.suggestion = undefined
  // Without the harness's list there is no telling which call finished, so assume it was the only one.
  task.backgroundCalls = undefined
}

/**
 * Applies one harness-neutral agent event (see electron/agentEvents.ts) to a task: typed transcript items and status
 * changes. Pure apart from mutating `task`. Each backend translates its own wire format into these events first.
 */
export function applyAgentEvent(task: Task, ev: AgentEvent) {
  if (!ev) return
  if (ev.type !== 'process_exit') task.sessionStarted = true // the harness has created the session

  switch (ev.type) {
    case 'session': {
      // Some agents choose the conversation's id themselves; it is what must be used to continue it.
      if (ev.sessionId && ev.sessionId !== task.sessionId) task.sessionId = ev.sessionId
      const claude = harnessOf(task) === 'claude' // "Default" model and effort are Claude's settings
      if (claude && task.runModel === '' && ev.model) claudeDefaultModel.value = ev.model // no model was asked for, so this is what Default means
      // Every prompt starts a new process and re-announces the session; only note it when it changes.
      if (claude && task.runEffort === '') claudeDefaultEffort.value = ev.defaultEffort ?? '' // no effort was asked for, so this is what Default means
      const last = [...task.messages].reverse().find((m) => m.kind === 'session')
      if (!last || (last.kind === 'session' && last.model !== ev.model)) {
        task.messages.push({ kind: 'session', model: ev.model, toolCount: ev.toolCount, cwd: ev.cwd, permissionMode: ev.permissionMode })
      }
      break
    }
    case 'text': {
      if (!ev.text.trim()) break
      resumeFromBackground(task)
      const { text: withoutEstimate, estimate } = extractEffortEstimate(ev.text)
      if (estimate) task.effortEstimate = estimate
      // Only a pull request review has comments to file; elsewhere the text is left exactly as written.
      const { text: withoutReview, review } = task.type === 'review-pr' ? extractReviewComments(withoutEstimate) : { text: withoutEstimate, review: undefined }
      if (review) task.reviewDraft = review
      const { text, meta } = extractTaskMeta(withoutReview)
      if (meta?.state) task.reportedState = meta.state
      // The first reply names the task; later titles are ignored, so a name only changes if the user renames it.
      if (meta?.title && (!task.title || task.titleProvisional)) {
        task.title = meta.title
        task.titleProvisional = undefined
        if (meta.description) task.description = meta.description
      }
      const { body, verification } = splitVerification(text)
      if (body) task.messages.push({ kind: 'assistant', text: body })
      if (verification) task.messages.push({ kind: 'verification', text: verification })
      break
    }
    case 'thinking':
      if (ev.text.trim()) resumeFromBackground(task)
      if (ev.text.trim()) task.messages.push({ kind: 'thinking', text: ev.text })
      break
    case 'tool_start':
      resumeFromBackground(task)
      if (startsBackgroundWork(ev.name, ev.input) && !ev.parentId) (task.backgroundCalls ??= []).push(ev.id)
      // A wakeup that fires leaves nothing behind to say so, but then the process soon exits, which settles the task.
      if ((ev.name === 'ScheduleWakeup' || ev.name === 'CronCreate') && !ev.parentId) task.wakeup = ev.input?.stop === true ? undefined : true
      task.messages.push({ kind: 'tool', id: ev.id, name: ev.name, input: ev.input ?? {}, status: 'running', parentId: ev.parentId })
      break
    case 'tool_end': {
      const tool = [...task.messages].reverse().find((m): m is Extract<ChatMessage, { kind: 'tool' }> => m.kind === 'tool' && m.id === ev.id)
      if (!tool) break
      tool.status = ev.ok ? 'ok' : 'error'
      tool.output = ev.output
      tool.patch = ev.patch
      break
    }
    case 'cache': {
      // Only the first piece of a reply sets the time: later ones arrive further from when the request was made.
      if (task.promptCache?.messageId === ev.messageId) break
      const lifetimeMs = ev.lifetimeMs === null ? undefined : ev.lifetimeMs ?? task.promptCache?.lifetimeMs
      task.promptCache = lifetimeMs ? { at: Date.now(), lifetimeMs, messageId: ev.messageId, size: ev.read + ev.written, model: ev.model, effort: task.runEffort } : undefined
      break
    }
    case 'compacted':
      delete task.promptCache?.size
      break
    case 'result': {
      // A harness may report a per-prompt cost, or only a running total for the session; with only a total, difference it.
      const totalCostUsd = ev.totalCostUsd ?? 0
      const prev = [...task.messages].reverse().find((m) => m.kind === 'summary')
      const costUsd = ev.costUsd ?? Math.max(0, totalCostUsd - (prev?.kind === 'summary' ? prev.totalCostUsd : 0))
      task.messages.push({ kind: 'summary', ok: ev.ok, durationMs: ev.durationMs, costUsd, totalCostUsd, tokens: ev.tokens, turns: ev.turns, denials: ev.denials })
      if (!ev.ok) fail(task, ev.error ?? 'The agent reported an error')
      else {
        // The agent's turn is over. If it says the original request is resolved the task is done (the user
        // can still come back with more); otherwise it's waiting for us.
        // Unless background work is pending: the process stays alive and will write more once that finishes.
        if (awaitsWork(task)) { task.status = 'background'; break } // keep reportedState for when it settles
        task.status = task.reportedState === 'resolved' ? 'done' : 'awaiting-input'
      }
      task.reportedState = undefined
      break
    }
    case 'background':
      // The status is left alone: when a job ends, either the agent wakes or its process exits.
      task.background = ev.ids.length ? ev.ids : undefined
      task.backgroundCalls = undefined // the list is the better record
      break
    case 'suggestion':
      if (task.status !== 'running') task.suggestion = ev.text // while running it would be about an earlier reply
      break
    case 'ui_request':
      if (ev.action === 'show_diff') task.diffRequests = (task.diffRequests ?? 0) + 1
      break
    case 'approval_request':
      task.messages.push({ kind: 'approval', id: String(ev.id), toolName: String(ev.toolName), input: ev.input ?? {}, key: String(ev.key ?? ''), state: 'pending' })
      task.status = 'awaiting-input' // paused until the user decides
      break
    case 'process_exit':
      // The process is gone, so whatever it was waiting for can no longer wake it.
      clearBackground(task)
      if (task.status === 'background') {
        task.status = task.reportedState === 'resolved' ? 'done' : 'awaiting-input'
        task.reportedState = undefined
      }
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
