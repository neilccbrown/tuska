export interface SendPromptRequest {
  taskId: string
  /** Checkout directory the agent runs in. */
  cwd: string
  /** Claude session id for this task's conversation. */
  sessionId: string
  /** False for the task's first prompt (creates the session), true after. */
  resume: boolean
  prompt: string
}

/** Work that exists only in a task's checkout (not on any remote). */
export interface RepoState {
  uncommitted: number
  unpushed: number
  stashes: number
}

export interface AppInfo {
  runtime: 'electron' | 'web'
  version: string
  details: string
}

/** Everything the UI needs from the host environment. Add native features here. */
export interface Platform {
  getAppInfo(): Promise<AppInfo>
  /** Clones a repository into a fresh per-task checkout; resolves to its path. */
  cloneRepo(taskId: string, gitUrl: string): Promise<string>
  /** Streams git's progress lines while a clone runs. Returns an unsubscribe. */
  onCloneProgress(cb: (taskId: string, line: string) => void): () => void
  /** Inspects a checkout for uncommitted changes, unpushed commits and stashes. */
  getRepoState(cwd: string): Promise<RepoState>
  /** Sends a prompt to the task's agent session (rejects if busy or no checkout). */
  sendPrompt(req: SendPromptRequest): Promise<void>
  /** App state as JSON text, or null on first run. */
  loadState(): Promise<string | null>
  saveState(json: string): Promise<void>
  /** Streams raw agent events (Claude stream-json plus `process_exit`). Returns an unsubscribe. */
  onAgentEvent(cb: (taskId: string, event: unknown) => void): () => void
}
