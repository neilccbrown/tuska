import type { ApprovalBroker } from '../approvals'
import type { AgentEvent, AgentModel, BackendCapabilities, HarnessId } from '../agentEvents'

export interface SendRequest {
  /** Which coding harness runs this prompt; Claude Code when absent. */
  harness?: HarnessId
  cwd: string
  sessionId: string
  /** False for the first prompt of a session (creates it); true afterwards (continues it). */
  resume: boolean
  prompt: string
  /** Actions the user has already allowed for this task (see approvals.ts). */
  allowRules?: string[]
  /** This task's own dev-server port (web apps only); see setup.ts. */
  devPort?: number
  /** True when the task already has its title and description, so the agent is not asked for them again. */
  named?: boolean
  /** The user's own extra instructions, appended to the system prompt after ours. */
  extraInstructions?: string
  /** The "## Verification" request: false leaves it out, a string is the user's own wording, absent is the built-in one. */
  verification?: string | false
  /** A model name or alias the harness understands; its own default when absent. */
  model?: string
  /** Claude only: a session that may look at the checkout (read files, read-only git) but change nothing and never asks for approval. */
  readOnly?: boolean
  /** Images to give the model as part of the message (only for a harness whose `images` capability is set). */
  images?: { mediaType: string; data: string; /** The file itself, for a harness that takes a path. */ path: string; name: string }[]
  /** An effort level; the harness's own default when absent. */
  effort?: string
}

/** What the runner hands a backend for one prompt. */
export interface BackendContext {
  taskId: string
  /** Present when interactive approval is available; a backend that cannot use it simply ignores it. */
  broker?: ApprovalBroker
  portGuardPath?: string
  /** Reports one normalised event. */
  emit: (ev: AgentEvent) => void
  /** Reports that the agent process is over (code -1 and a message if it could not start). Call exactly once, last. */
  exit: (code: number | null, stderr: string) => void
}

/** A prompt's run in progress. */
export interface BackendRun {
  /** Stops it mid-run; the session stays on disk so the next prompt can continue it. */
  interrupt(): void
  /**
   * Gives the running agent another message, to take in as soon as it can without stopping what it is doing. False if
   * this run can no longer take one. Absent for a harness that has no way to do it.
   */
  steer?(prompt: string, images?: SendRequest['images']): boolean | Promise<boolean>
}

export type BackendCheck = { ok: true } | { ok: false; problem: 'missing' | 'signed-out' }

/**
 * One coding harness. The runner (agent.ts) owns what is common to all of them (one run per task at a time, interrupts,
 * noticing a push); a backend owns starting its agent and translating everything it says into AgentEvents.
 */
export interface AgentBackend {
  /** Stable identifier, saved with tasks. */
  readonly id: HarnessId
  /** What to call it in the interface. */
  readonly label: string
  readonly capabilities: BackendCapabilities
  /** Is it installed and signed in? Used at startup to warn before the first prompt fails. */
  check(): Promise<BackendCheck>
  /** The account's current usage, read without sending a prompt (no tokens spent): quota/allowance events, or none if it cannot be read. Never throws. */
  probeUsage?(): Promise<AgentEvent[]>
  /** The models on offer to this account, read without sending a prompt. Absent for Claude, whose aliases are fixed. Never throws. */
  listModels?(): Promise<AgentModel[]>
  /** Starts one prompt. Events and the final exit come back through `ctx`. */
  start(req: SendRequest, ctx: BackendContext): BackendRun
}
