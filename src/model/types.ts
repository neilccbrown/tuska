import type { HarnessId } from '../../electron/agentEvents'
import type { TaskTypeId } from './taskTypes'
import type { DraftReviewResult, ReviewComment, SetupResult } from '../platform/types'

/** `background`: the agent ended its turn but its process is alive with background work (a command, sub-agent, monitor or wakeup) that will make it write more when it finishes. */
export type TaskStatus = 'idle' | 'running' | 'background' | 'awaiting-input' | 'error' | 'done'

export interface TokenUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** One entry in a task's transcript. `kind` decides how it is rendered (see display.ts). */
export type ChatMessage =
  | { kind: 'user'; text: string; /** Attached images sent with it (checkout paths), so a resend carries them again. */ images?: string[] }
  | { kind: 'assistant'; text: string }
  | { kind: 'thinking'; text: string }
  /** The agent's account of how it checked its work (split from the end of a reply). */
  | { kind: 'verification'; text: string }
  | {
      kind: 'tool'
      /** The task was archived: the output is gone and the input cut short (see archiveTrim.ts). */
      trimmed?: boolean
      /** tool_use id, used to attach the result when it arrives */
      id: string
      name: string
      input: Record<string, unknown>
      status: 'running' | 'ok' | 'error'
      /** Text the tool returned (truncated). */
      output?: string
      /** Unified-diff lines, for edits. */
      patch?: string[]
      /** A high-level one-liner of what a Bash call was for, written on demand the first time the user opens it. */
      summary?: string
      /** Set when issued by a sub-agent rather than the main agent. */
      parentId?: string
    }
  /** The agent paused to ask whether it may run something it isn't automatically allowed to. */
  | {
      kind: 'approval'
      trimmed?: boolean
      id: string
      toolName: string
      input: Record<string, unknown>
      /** Identifies "the same action", for "allow for this task". */
      key: string
      state: 'pending' | 'allowed' | 'denied' | 'cancelled'
      /** True if the user chose to allow this action for the rest of the task. */
      remembered?: boolean
      /** For an AskUserQuestion request: the user's answer to each question (by question text). */
      answers?: Record<string, string>
    }
  /** A line from the app itself rather than the agent: a "Check progress" answer (pending until it arrives) or a note that the user interrupted the run. */
  | { kind: 'note'; label: string; text: string; pending?: boolean }
  | { kind: 'session'; model: string; toolCount: number; cwd: string; permissionMode?: string }
  | {
      kind: 'summary'
      ok: boolean
      durationMs: number
      /** Cost of this prompt only (not the session running total). */
      costUsd: number
      /** Claude's session running total as of this prompt; kept so per-prompt cost can be derived if needed. */
      totalCostUsd: number
      tokens?: TokenUsage
      turns: number
      denials: { tool: string; detail: string }[]
    }
  /** `interrupted`: the run was cut off (app closed, connection lost), so its last prompt can be sent again. */
  | { kind: 'error'; text: string; interrupted?: boolean }

export type MessageKind = ChatMessage['kind']

export type Checkout =
  | { state: 'cloning'; log: string[]; /** Estimated overall progress, 0-100. */ percent: number }
  /** Cloned, but still being brought up to date (git); nothing can be sent yet. */
  | { state: 'setup'; path: string; log: string[] }
  /** Usable. `installing` is set while dependencies are still being installed alongside (the agent is told so). */
  | { state: 'ready'; path: string; installing?: { log: string[] } }
  | { state: 'error'; error: string; /** The failed clone left nothing behind, so it can be run again. */ retryable?: boolean }
  /** Deleted when the task was archived; the transcript remains but the agent can't continue. */
  | { state: 'removed' }

/** The agent's proposed review of a pull request, and what has been done with it. */
export interface ReviewDraft {
  summary?: string
  comments: ReviewComment[]
  /** `filing` while the request to GitHub is in flight; `filed` once the pending review exists there. */
  state?: 'filing' | 'filed'
  result?: DraftReviewResult
  /** Why filing failed (the comments are kept, so it can be tried again). */
  error?: string
}

/** What the agent says about the task after a reply (from its <task-meta> block). */
export type AgentState = 'resolved' | 'needs-input' | 'incomplete'

/** What happened when a new checkout was prepared (see electron/setup.ts). */
export interface TaskSetup {
  /** The install command that was run, e.g. "npm ci"; absent if there was nothing to install. */
  command?: string
  /** Set if the install failed. The task is still usable. */
  error?: string
  /** Why no dev-server port could be assigned. */
  portError?: string
  /** The last lines of the install output. */
  log?: string[]
  /** Set for a recognised web app, e.g. "Vite". */
  framework?: string
  /** Commands that probably start its dev server (e.g. "npm run dev"), best guess first. */
  devCommands?: string[]
  /** Commands that probably run the project (e.g. "./gradlew run"), best guess first. */
  runCommands?: string[]
  /** Tracked files an install had modified, which were put back. */
  restored?: string[]
}

/** A task's dev server, as last reported by the host. Not persisted: servers do not outlive the app. */
export interface DevServer {
  /** starting: the command is running but nothing answers on the port yet. */
  status: 'starting' | 'running' | 'stopped' | 'failed'
  /** The end of its output, for diagnosing a failure. */
  log: string[]
  /** Exit code, when it has ended. */
  code?: number | null
}

/**
 * A task's run command, as last reported by the host. Unlike a dev server it is expected to end: it is run, finishes
 * (or fails), and is run again. Not persisted.
 */
export interface RunCommandState {
  /** running: the command is going; its output so far is in `log`. stopped: it finished (exit 0) or was stopped. */
  status: 'running' | 'stopped' | 'failed'
  /** The end of its output. */
  log: string[]
  /** Exit code, when it has ended. */
  code?: number | null
}

/** The agent's up-front guess at how long its reply to the latest prompt will take. */
export interface EffortEstimate {
  duration: 'short' | 'medium' | 'long'
  reason?: string
}

export interface Task {
  id: string
  name: string
  status: TaskStatus
  /** What this run has working in the background, as the harness lists it (the `background` event). */
  background?: string[]
  /** Counts the agent's requests to show the diff (the `ui_request` event); the chat opens it each time this goes up. */
  diffRequests?: number
  /** Background tool calls seen but not (yet) listed by the harness, for a version that sends no list (see `startsBackgroundWork`). */
  backgroundCalls?: string[]
  /** This run has a wakeup or cron job set, which no list includes. */
  wakeup?: boolean
  /** Short label shown in the task list; from the agent, or provisionally from the first prompt. */
  title?: string
  /** True while `title` and `description` are only taken from the first prompt; the agent's first reply replaces them, once. */
  titleProvisional?: boolean
  /** Name the user chose via Rename; permanently overrides `title`. Blank/unset means the AI title shows. */
  customTitle?: string
  /** What the task is trying to achieve; shown at the top of the task's pane. */
  description?: string
  /** True while `description` only records the user's own edits in the file view (no agent prompt yet). */
  manualEdit?: boolean
  /** Actions the user allowed for the rest of this task (keys from approval requests). */
  allowedActions?: string[]
  /** Estimate for the current/latest reply; reset on each prompt. Not shown in the UI (yet). */
  effortEstimate?: EffortEstimate
  /** The agent's guess at the next prompt, offered in the empty prompt box; cleared once a prompt is sent. */
  suggestion?: string
  /** State reported in the current reply, applied when the run finishes. */
  reportedState?: AgentState
  /** True once the Contribute button was used, or the agent pushed to the remote, and no other prompt has been sent since: the button is then "Done". */
  uploaded?: boolean
  /** Set once "Done" is clicked: the task is archived when the project's Done condition (`mode`) is met for the pushed commit. */
  finish?: { startedAt: number; mode?: DoneWhen; sha?: string; shaSeenAt?: number; note?: string; pendingRuns?: { name: string; url?: string }[] }
  /** Why a pending "Done" was abandoned (CI failed, or work was left unpushed). */
  finishError?: string
  /** Link to the failed CI run, when finishError is a CI failure. */
  finishErrorUrl?: string
  /** True when finishError is a CI failure (the task's icon then shows an error). */
  finishCiFailed?: boolean
  /** Name of the failed CI run, when finishError is a CI failure. */
  finishFailedName?: string
  /** The commit whose CI failed, so a later green default branch containing it can still archive the task. */
  finishFailedSha?: string
  /** Unset until the user picks a type for a newly created task. */
  type?: TaskTypeId
  /** True while a "fix ticket" task is still choosing its ticket from the issue browser (before the chat opens). */
  pickingIssue?: boolean
  /** True while a "fix CI" task is still choosing the failed run to fix. */
  pickingCiRun?: boolean
  /** True while a "review a pull request" task is still choosing the pull request. */
  pickingPullRequest?: boolean
  /** The pull request a "review a pull request" task is about. */
  pullRequest?: { url: string; key: string; title: string; /** Absent in tasks saved before GitLab was supported (so GitHub). */ forge?: 'github' | 'gitlab' }
  /** The comments the agent proposed on that pull request in its latest review, for the user to file as a draft review on GitHub. */
  reviewDraft?: ReviewDraft
  /** How the checkout was prepared (dependencies installed, ...). */
  setup?: TaskSetup
  /** This task's own dev-server port, unique across all projects and tasks. Web apps only. */
  devPort?: number
  /** The dev server started for this task from the project's dev command. */
  devServer?: DevServer
  /** True while the user still has to say how to start this project's dev server (asked once per project). */
  awaitingDevCommand?: boolean
  /** The project's run command, as last run in this task. */
  run?: RunCommandState
  /** True while the user is being asked how to run this project (they pressed Run and the project has no run command yet). */
  awaitingRunCommand?: boolean
  /** When the task was created (ms since epoch); absent for tasks made before this was recorded. Only used for the usage statistics. */
  createdAt?: number
  /** Absent for mock tasks that have no checkout. */
  checkout?: Checkout
  /** When the conversation's prompt cache was last used, and how long it lasts from then (see promptCache.ts). */
  promptCache?: {
    at: number
    lifetimeMs: number
    messageId: string
    /** How much was cached then (absent once the conversation has been compacted), and with which model and effort. */
    size?: number
    model?: string
    effort?: string
  }
  /** Claude session id (a UUID) for this task's conversation. */
  sessionId: string
  /** True once the session exists on disk, so later prompts must `--resume` it. */
  sessionStarted: boolean
  messages: ChatMessage[]
  /** Archived tasks are tucked into their project's "Archived" section; their working copy is normally deleted. */
  archived?: boolean
  /** The Engage pane's own conversation (a separate, read-only agent session in the same checkout). Shaped like a task so its events can be handled the same way. */
  engage?: Task
  /** True while the Engage pane is showing beside this task; saved, so it is still there after a restart. */
  engageOpen?: boolean
  /** Text typed into the Engage pane but not yet sent. */
  engageDraft?: string
  /** Engage conversations the user has finished, oldest first; any of them can be resumed. */
  engagements?: Task[]
  /** Unsent text in the prompt box. */
  draft: string
  /** Files pasted or dropped into the prompt box and not yet sent; already saved in the checkout, listed in the prompt when it is sent. */
  attachments?: { name: string; path: string; /** Set when the agent is given the image itself, not just the path. */ inline?: boolean }[]
  /** Messages written while the agent was busy: each is sent, in order, once it is ready. */
  queued?: { id: string; text: string; images?: string[] }[]
  /** An Engage conversation only: when its last message arrived or was sent (ms since epoch). */
  lastAt?: number
  /** When the current run started (ms since epoch); set when a prompt is sent. */
  runStartedAt?: number
  /** The coding agent this task's conversation belongs to, fixed when the task is made (a session cannot move between agents). Claude Code when absent. */
  harness?: HarnessId
  /** Model and effort chosen for this task with the header dropdowns; undefined follows the project's (or central) default. '' means Claude's own default. */
  model?: string
  effort?: string
  /** The model requested for the run in progress ('' for Claude's default), so a session start can tell what "Default" is. Not persisted. */
  runModel?: string
  /** The same for effort. */
  runEffort?: string
}

/** What has to happen after Contribute before a task counts as "Done" and is archived. */
export type DoneWhen = 'ci' | 'merged' | 'pr'

export interface Project {
  id: string
  name: string
  /** Origin: the remote Git URL tasks are cloned from; CI status is read from here. */
  gitUrl: string
  /** Upstream repository, when different from origin (e.g. you work on a fork). Issues are counted here. */
  upstreamUrl?: string
  /**
   * The command that starts this project's dev server (e.g. "npm run serve:python"), run in each task's checkout on that
   * task's own port. Undefined until the user has been asked; '' means they chose not to start one automatically.
   */
  devCommand?: string
  /**
   * The command that runs this project when it is not (only) a web app, e.g. "./gradlew run". Run from the task's Run
   * button in its checkout; it is expected to end, and is run again as needed. Undefined until the user sets one.
   */
  runCommand?: string
  /** When a task is Done and archived: CI passed on the pushed commit (the default), the work is in the target branch, or a pull request exists for it. */
  doneWhen?: DoneWhen
  /** Prompt texts that override the central ones in Settings, for this project only. */
  prompts?: { upload?: string; instructions?: string }
  /** The coding agent new tasks in this project use. Claude Code when absent. */
  harness?: HarnessId
  /** Model and effort that override the central defaults in Settings, for this project's tasks, per coding agent. '' means the agent's own default. */
  ai?: import('./settings').AiOverrideSettings
  /** Tool settings that override the central ones in Settings, for this project only. */
  tools?: { terminalCommand?: string }
  /** Branch the +N/-X change counts are measured against (per project; blank means upstream/main). */
  gitTarget?: string
  /** Minutes between automatic fetches of this project's remote (overrides the central setting; 0 = never). */
  autoFetchMinutes?: number
  /** Overrides the central "Speed up npm installation" setting for this project; absent follows the central one. */
  fastInstall?: boolean
  /** The user trusts this project's own setup script (`.tuska/setup.sh` or `setup.bat`) to run on their machine. Set in the wizard; absent for projects made before it existed. */
  trusted?: boolean
  /** How many ready-made checkouts to keep waiting for new tasks. 0 or absent = none (the default). */
  poolSize?: number
  /** The ready-made checkouts (see poolSize). They are expired after POOL_MAX_AGE_MS. */
  pool?: PoolEntry[]
  tasks: Task[]
}

/** A checkout made and set up in the background so that a new task can start from it at once. */
export interface PoolEntry {
  id: string
  createdAt: number
  state: 'preparing' | 'ready'
  path?: string
  /** What setting it up found and did (dependencies, dev-server port). */
  setup?: SetupResult
}

/** A pooled checkout older than this is deleted: its dependencies may need redoing, and it takes disk space. */
export const POOL_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000
export const MAX_POOL_SIZE = 5
/** A pooled checkout still being made after this long is given up on, so one stuck clone or install cannot stop every pool. */
export const POOL_PREPARE_TIMEOUT_MS = 30 * 60 * 1000
