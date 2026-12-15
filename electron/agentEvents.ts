/**
 * The harness-neutral events a coding agent run produces. Every backend (Claude Code today; others later) translates its
 * own wire format into these, and the interface (src/model/events.ts) only ever sees these. No imports, so
 * both the Electron/Node side and the renderer can use it (plus one tiny shared helper).
 */

/** Short one-line description of a tool's input, e.g. the command or file path. */
export function summarizeInput(input: Record<string, unknown> | undefined): string {
  const v = input?.command ?? input?.file_path ?? input?.pattern ?? input?.path ?? input?.url ?? input?.query ?? input?.detail ?? ''
  return String(v)
}

export interface AgentTokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** One slash command's name, as the harness reports it. */
export interface AgentCommands {
  names: string[]
  /** Names the harness lists but that only work in its own terminal UI. */
  hidden?: string[]
  /** Short descriptions found by the host, by command name. */
  descriptions?: Record<string, string>
}

/** The run has started (or re-announced itself, as every prompt of a resumed session does). */
export interface SessionEvent {
  type: 'session'
  model: string
  cwd: string
  toolCount: number
  permissionMode?: string
  /** The harness's own id for this conversation, when it chooses it (Codex does), to be used instead of the app's to continue it. */
  sessionId?: string
  /** The effort the harness runs at when none was asked for. */
  defaultEffort?: string
  commands?: AgentCommands
}

export interface TextEvent { type: 'text'; text: string; parentId?: string }
export interface ThinkingEvent { type: 'thinking'; text: string; parentId?: string }
export interface ToolStartEvent { type: 'tool_start'; id: string; name: string; input: Record<string, unknown>; parentId?: string }
export interface ToolEndEvent {
  type: 'tool_end'
  id: string
  ok: boolean
  output: string
  /** Unified-diff lines, for an edit. */
  patch?: string[]
}

/** The account's utilisation of its usage allowance windows (fractions are whatever the harness reports; see usage.ts). */
export interface QuotaWindow { utilization: number; resetsAt: number }
export interface QuotaEvent {
  type: 'quota'
  fiveHour?: QuotaWindow
  sevenDay?: QuotaWindow
  /** Weekly limits that apply to one model only. Present (perhaps empty) when the source lists them all; absent when it says nothing about them. */
  modelWeeks?: (QuotaWindow & { model: string })[]
  /** Usage credits bought on top of the plan. Null when they are turned off; absent when the source says nothing about them. */
  extraUsage?: ExtraUsage | null
}

/** This month's usage credits, in whole units of `currency`. No `limit` when none is set. */
export interface ExtraUsage { used: number; limit?: number; currency: string }

/**
 * What a non-Claude harness (or a Claude credit plan) reports about the account's allowance: any number of windows
 * (monthly, weekly...), and credits. Account-wide, like `quota`.
 */
export interface AllowanceWindow {
  /** How long the window lasts, when known. */
  minutes?: number
  /** Used share, 0..1. */
  utilization: number
  /** Epoch seconds, when known. */
  resetsAt?: number
  /** Shown instead of a duration when the window has no fixed length (e.g. "Premium requests"). */
  label?: string
}
export interface AllowanceEvent {
  type: 'allowance'
  harness: 'claude' | 'codex' | 'copilot'
  windows: AllowanceWindow[]
  /** Prepaid credits. `balance` is in the account's currency, when reported. */
  credits?: { balance?: number; unlimited?: boolean }
  /** Usage has gone past the plan's allowance and is being billed as extra. */
  overage?: boolean
  plan?: string
}

/**
 * A request of the task's own conversation (not a sub-agent's) read or wrote the harness's prompt cache, which starts
 * the cache's lifetime again.
 */
export interface CacheEvent {
  type: 'cache'
  /** The reply this belongs to; one reply can be reported in several pieces. */
  messageId: string
  /** How long what was written stays cached; absent when the request only read the cache, null if it was not said in a form we know. */
  lifetimeMs?: number | null
  /** Tokens read from the cache, and newly written to it. */
  read: number
  written: number
  model?: string
  /** The names the lifetimes of what was written came under, when we could not make sense of them. */
  unknownFields?: string[]
}

/** The conversation was summarised to shorten it, so the next request cannot read most of what was cached. */
export interface CompactedEvent { type: 'compacted' }

/** A prompt's run is over. */
export interface ResultEvent {
  type: 'result'
  ok: boolean
  durationMs: number
  turns: number
  /** Cost of this prompt alone, when the harness can say. */
  costUsd?: number
  /** The session's running total, when the harness reports one instead (or as well). */
  totalCostUsd?: number
  tokens?: AgentTokens
  denials: { tool: string; detail: string }[]
  /** Why it failed, when `ok` is false. */
  error?: string
}

/** The harness's guess at what the user will ask next. It arrives after the run's `result`. */
export interface SuggestionEvent { type: 'suggestion'; text: string }

/**
 * Everything the harness is now running in the background (commands, sub-agents, monitors), each time that changes: the
 * whole list, not a difference. Finishing one of these wakes the agent.
 */
export interface BackgroundEvent { type: 'background'; ids: string[] }

/** The agent is paused until the user allows or denies an action. Emitted by the ApprovalBroker, whatever the harness. */
export interface ApprovalRequestEvent {
  type: 'approval_request'
  id: string
  toolName: string
  input: Record<string, unknown>
  key: string
}

/** The agent asked the app to change its own interface (the `show_diff` tool). Emitted by the ApprovalBroker. */
export interface UiRequestEvent { type: 'ui_request'; action: 'show_diff' }

/** The agent process ended. `interrupted` is true when the user cut it short on purpose. */
export interface ProcessExitEvent { type: 'process_exit'; code: number | null; stderr: string; interrupted?: boolean }

/** Emitted by the host rather than the agent: the task's dev server changed state. */
export interface DevServerEvent { type: 'dev_server'; status: 'running' | 'stopped' | 'failed'; code?: number | null; log?: string[] }

/** Emitted by the host: the task's run command (`./gradlew run`) produced output or ended. `stopped` is a clean end, `failed` an error. */
export interface RunCommandEvent { type: 'run_command'; status: 'running' | 'stopped' | 'failed'; code?: number | null; log?: string[] }

/** Emitted by the host: a run changed what the remote has. `superseded` if a newer prompt had already started by the time that was noticed. */
export interface RemoteUpdatedEvent { type: 'remote_updated'; superseded?: boolean }

export type AgentEvent =
  | SessionEvent | TextEvent | ThinkingEvent | ToolStartEvent | ToolEndEvent | QuotaEvent | AllowanceEvent | CacheEvent | CompactedEvent | ResultEvent
  | SuggestionEvent | BackgroundEvent | ApprovalRequestEvent | UiRequestEvent | ProcessExitEvent | DevServerEvent | RunCommandEvent | RemoteUpdatedEvent

/** A model a coding agent offers, and the effort levels it accepts (none if it has no such setting). */
export interface AgentModel {
  id: string
  efforts: string[]
  /** The one the agent uses when none is named, where it says. */
  isDefault?: boolean
}

/** What a backend can do, so the interface can hide what a harness lacks instead of assuming Claude. */
export interface BackendCapabilities {
  /** Reports the account's usage-allowance windows (`quota` events). */
  quota: boolean
  /** Reports a dollar cost per prompt. */
  cost: boolean
  /** Lists slash commands in its `session` event. */
  slashCommands: boolean
  /** Asks the host before running some actions (the approval card). */
  approvals: boolean
  /** Takes images as part of the message (see attachments.ts); otherwise they are only given by path. */
  images: boolean
}

export type HarnessId = 'claude' | 'copilot' | 'codex' | 'pi'

/** The coding harnesses the app can drive, with what each can do, where to install its command-line program, and the environment variable that points at it. The backends and the interface both read this. */
export const HARNESSES: Record<HarnessId, { label: string; capabilities: BackendCapabilities; installUrl: string; binEnv: string }> = {
  claude: { label: 'Claude Code', installUrl: 'https://code.claude.com/docs/en/overview', binEnv: 'CLAUDE_BIN', capabilities: { quota: true, cost: true, slashCommands: true, approvals: true, images: true } },
  codex: { label: 'OpenAI Codex', installUrl: 'https://developers.openai.com/codex/cli', binEnv: 'CODEX_BIN', capabilities: { quota: true, cost: false, slashCommands: false, approvals: false, images: true } },
  copilot: { label: 'GitHub Copilot', installUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli', binEnv: 'COPILOT_CLI_PATH', capabilities: { quota: true, cost: false, slashCommands: false, approvals: true, images: true } },
  pi: { label: 'Pi', installUrl: 'https://pi.dev', binEnv: 'PI_BIN', capabilities: { quota: false, cost: true, slashCommands: false, approvals: true, images: true } },
}

export const isHarnessId = (v: unknown): v is HarnessId => typeof v === 'string' && Object.prototype.hasOwnProperty.call(HARNESSES, v)
