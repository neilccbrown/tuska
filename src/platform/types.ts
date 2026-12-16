import type { AgentEvent, AgentModel, HarnessId } from '../../electron/agentEvents'
import type { ClientReport } from '../../electron/telemetrySchema'

export interface SendPromptRequest {
  /** The coding agent to run; Claude Code when absent. */
  harness?: HarnessId
  taskId: string
  /** Checkout directory the agent runs in. */
  cwd: string
  /** Claude session id for this task's conversation. */
  sessionId: string
  /** False for the task's first prompt (creates the session), true after. */
  resume: boolean
  prompt: string
  /** Actions the user already allowed for this task. */
  allowRules?: string[]
  /** The task's own dev-server port; the agent is given it and its dev servers are moved onto it. */
  devPort?: number
  /** The task already has its title and description, so the agent is not asked for them again. */
  named?: boolean
  /** The user's own extra system-prompt instructions (central setting or the project's override). */
  extraInstructions?: string
  /** The "## Verification" request: false leaves it out, a string is the user's own wording, absent is the built-in one. */
  verification?: string | false
  /** Model alias for `--model`; omitted for Claude's default. */
  model?: string
  /** Effort level for `--effort`; omitted for Claude's default. */
  effort?: string
  /** Attached images (checkout-relative paths in the attachment folder) to give the model inline. Claude Code only for now. */
  images?: string[]
  /** A session that can only look (read files, read-only git), never change anything or ask for approval. Claude Code only. */
  readOnly?: boolean
}

/** The outcome of preparing a new checkout: dependencies installed, and a dev-server port for web apps. */
/** Which part of setting up a checkout to do: its dependencies, its dev-server port, or both (the default). */
export type SetupPhase = 'install' | 'port' | 'all'

export interface SetupResult {
  install?: { command: string; ok: boolean; error?: string; skippedScripts?: boolean; copiedFrom?: string }
  log: string[]
  webApp?: { framework: string; scripts: string[] }
  devPort?: number
  /** Commands that probably start the dev server (e.g. "npm run dev"), best guess first. */
  devCommands?: string[]
  /** Commands that probably run the project (e.g. "./gradlew run"), best guess first. */
  runCommands?: string[]
  portError?: string
  restored: string[]
  hidden: string[]
}

/** What a fresh clone looks like: whether it is a web project, and the commands that probably start its dev server (best first). */
export interface ProjectDetection {
  webApp?: { framework: string; scripts: string[] }
  devCommands: string[]
  runCommands?: string[]
  /** How the repository is worked on, read from its history. Absent from older backends. */
  workflow?: RepoWorkflow
}

/** Facts from a repository's history that the new-project wizard turns into suggested settings. */
export interface RepoWorkflow {
  defaultBranch?: string
  /** Of the latest `sampled` commits on the default branch, how many came in through a pull or merge request. */
  sampled: number
  viaPr: number
  /** The CI service the repository is set up for, e.g. "GitHub Actions". */
  ci?: string
  /** A branch such as `develop` that is ahead of the default branch and contains it. */
  integrationBranch?: string
}

/** Work that exists only in a task's checkout (not on any remote). */
export interface RepoState {
  uncommitted: number
  unpushed: number
  stashes: number
  /** Lines added / removed relative to the upstream default branch (HEAD if none). */
  added?: number
  removed?: number
  /** The commit currently checked out. */
  head?: string
  /** True when the committed work is already in the target branch (as last fetched), by ancestry or because it was squash/rebase-merged. */
  merged?: boolean
}

/** One file behind the +/- counts of a RepoState, with its text on each side. */
export interface RepoDiffFile {
  path: string
  from?: string
  status: 'added' | 'deleted' | 'modified' | 'renamed'
  before: string
  after: string
  skipped?: 'binary' | 'large'
}

/** CI's verdict on one commit. */
/** What the default branch's head says about commits whose own CI failed (see electron/github.ts). */
export interface DefaultBranchCi {
  ci: CommitCi
  contained: string[]
  /** False if answered through the rate-limited anonymous API. */
  authenticated?: boolean
}

/** A pull (or merge) request that contains a commit. */
export interface CommitPr {
  url: string
  number: number
}

export interface CommitCi {
  state: 'none' | 'pending' | 'passed' | 'failed'
  runs: number
  failedName?: string
  failedUrl?: string
  pendingRuns?: { name: string; url?: string }[]
  /** False if answered through the rate-limited anonymous API instead of the user's own login. */
  authenticated?: boolean
}

export interface GitHubRepo { fullName: string; url: string; description: string; private: boolean; fork: boolean }

/** Open-issue and CI-queue counts for a project (GitHub and GitLab). A figure is absent if it couldn't be fetched. */
export interface RepoStats {
  issues?: number
  ciQueued?: number
  ciRunning?: number
  errors: Partial<Record<'issues' | 'ciQueued' | 'ciRunning' | 'ciLatest', string>>
  issuesRepo?: string
  ciRepo?: string
  /** The runs counted in ciQueued and ciRunning. */
  ciLive?: { name: string; status: 'queued' | 'in_progress'; branch?: string }[]
  /** True if fetched with the user's own login (`gh` / `glab`); false if anonymously (tightly rate-limited). */
  authenticated?: boolean
  /** When `authenticated` is false: why the user's login was not used. */
  anonymousReason?: string
  /** When fetched anonymously from a GitLab: its address (`https://host`), to sign in to from inside the app. */
  signInHost?: string
  /** Which host the figures came from, e.g. "GitHub" or "GitLab". */
  forge?: string
  /** The page listing the project's CI runs. */
  ciLink?: string
  /** The page listing the open issues (set by forge.ts). */
  issuesLink?: string
  /** True if neither the issues nor the CI repository is on a host we can query (so there is nothing to show). */
  unsupported?: boolean
  /** Runs the host lists as queued/running for over a day: stuck, so not included in the counts. */
  ciStale?: { name: string; status: 'queued' | 'in_progress'; createdAt: string; url: string }[]
  /** CI's verdict on the project's latest commit (the head of its shared history). */
  ciLatest?: CommitCi
}

/** One CI run, in a shape that does not depend on which host it came from. */
export interface CiRun {
  id: string
  /** The workflow (GitHub) or pipeline (GitLab). */
  name: string
  /** What the run was for, usually the commit or pull request title. */
  title?: string
  url: string
  state: 'passed' | 'failed' | 'pending' | 'cancelled' | 'skipped'
  branch?: string
  sha?: string
  createdAt: string
}

export interface CiRunList {
  forge?: string
  project: string
  runs: CiRun[]
  hasMore: boolean
  authenticated?: boolean
  /** The command that signs in to this host, e.g. "gh auth login". */
  signIn?: string
  /** When fetched anonymously from a GitLab: its address (`https://host`), to sign in to from inside the app. */
  signInHost?: string
}

/** A ticket from an issue tracker, in a shape that does not depend on which tracker it came from. */
export interface Issue {
  id: string
  /** What people call it: "#123" on GitHub, "PROJ-45" on Jira. */
  key: string
  title: string
  url: string
  state: 'open' | 'closed'
  labels: { name: string; color?: string }[]
  author?: string
  updatedAt: string
  comments?: number
}

export interface IssueQuery {
  repoUrl: string
  search?: string
  state?: 'open' | 'closed' | 'all'
  /** 1-based. */
  page?: number
}

/** A pull request, for the "review a pull request" picker. */
export interface PullRequest {
  id: string
  /** "#123" on GitHub, "!123" on GitLab. */
  key: string
  forge: 'github' | 'gitlab'
  title: string
  url: string
  state: 'open' | 'closed' | 'merged'
  draft: boolean
  author?: string
  assignees: string[]
  /** True if assigned to the signed-in user. */
  assignedToMe: boolean
  updatedAt: string
  comments?: number
  labels: { name: string; color?: string }[]
}

/** A comment the agent proposes on a line of a pull request. */
export interface ReviewComment {
  path: string
  line: number
  /** RIGHT is the new version of the file (the default), LEFT the old one. */
  side?: 'LEFT' | 'RIGHT'
  body: string
}

export interface DraftReviewRequest { url: string; summary?: string; comments: ReviewComment[] }

export interface DraftReviewResult {
  /** The pull request's "Files changed" page, where the pending review can be read, edited and submitted. */
  pageUrl: string
  reviewUrl?: string
  placed: number
  unplaced: number
}

export interface PullRequestList {
  forge: string
  forgeName: string
  project: string
  pulls: PullRequest[]
  hasMore: boolean
  viewer?: string
  authenticated?: boolean
  signIn?: string
  /** When fetched anonymously from a GitLab: its address (`https://host`), to sign in to from inside the app. */
  signInHost?: string
}

export interface IssueList {
  tracker: string
  trackerName: string
  project: string
  issues: Issue[]
  hasMore: boolean
  authenticated?: boolean
  /** The command that signs in to this tracker, e.g. "gh auth login". */
  signIn?: string
  /** When fetched anonymously from a GitLab: its address (`https://host`), to sign in to from inside the app. */
  signInHost?: string
}

/** One GitLab as the sign-in settings see it (see electron/gitlabAuth.ts). */
export interface GitLabHostAuth {
  /** `https://host[:port]` */
  base: string
  host: string
  signedIn: boolean
  /** The GitLab username, if it could be read when signing in. */
  user?: string
  /** The Application ID that will be used: the one the user gave, else the built-in one. */
  clientId?: string
  /** True if `clientId` is the one built into the app. */
  builtInClient: boolean
  /** True while a sign-in is waiting for the browser. */
  waiting: boolean
  /** Why the last sign-in failed or ended, until the next one starts. */
  error?: string
}

export interface GitLabAccounts {
  /** False while GitLab support is switched off: there is nothing to sign in to. */
  enabled: boolean
  /** What to register as the OAuth application's redirect URI. */
  redirectUri: string
  /** The scope the application needs. */
  scope: string
  /** GitLabs (`https://host`) with an Application ID built into the app, so signing in needs no setup. */
  builtIn: string[]
  hosts: GitLabHostAuth[]
}

export interface AppInfo {
  runtime: 'electron' | 'web'
  version: string
  details: string
  /** True when started with `npm run dogfood`: the app can pull its own repository and restart itself. */
  dogfood?: boolean
}

/** A reply that does not fit what the app believes about the prompt cache (see model/promptCache.ts). Holds nothing of the conversation. */
export interface CacheAnomaly {
  kind: 'early-miss' | 'unknown-lifetime'
  at: string
  sessionId: string
  model?: string
  readTokens: number
  writtenTokens: number
  expectedTokens?: number
  minutesSinceUse?: number
  lifetimeMinutes?: number
  fields?: string[]
}

/** Where a dogfood checkout stands: when it was last updated and how far behind its upstream it is. */
export interface DogfoodStatus {
  updatedAt: string
  behind: number | null
}

/** What a dogfood update did (the app restarts right after). */
export interface DogfoodResult {
  before: string
  after: string
  updated: boolean
  installed: boolean
  output: string
}

export interface ContentSearchRequest { gitUrl: string; query: string; matchCase: boolean }
/** Whose history: a project's shared repository, or a task's own checkout. */
export type HistorySource = { gitUrl: string } | { cwd: string }
export interface Commit {
  sha: string
  parents: string[]
  author: string
  /** Commit date, ISO 8601. */
  date: string
  subject: string
  refs: { name: string; kind: 'branch' | 'remote' | 'tag' | 'head'; current?: boolean }[]
  /** On a local branch (or HEAD) but on no remote branch: not pushed. */
  localOnly?: boolean
}
export interface History { commits: Commit[]; /** True if there are older commits than these. */ truncated: boolean }
export interface CommitDetail {
  subject: string
  /** The rest of the commit message, after the subject. */
  body: string
  /** `status` is git's letter (A, M, D, R, C, T); `from` is where a renamed or copied file came from. */
  files: { status: string; path: string; from?: string }[]
  truncated: boolean
}

export interface ContentSearchResult {
  matches: { path: string; line: number; text: string }[]
  /** True if there were more matches than were returned. */
  truncated: boolean
}

/** A file's content for the viewer/editor. `version` identifies exactly these bytes (used to detect changes before saving). */
export type FileRead =
  | { kind: 'text'; text: string; version: string }
  | { kind: 'binary' }
  | { kind: 'large'; size: number }

export type FileWriteResult = { ok: true; version: string } | { ok: false; conflict: true }

/** Everything the UI needs from the host environment. Add native features here. */
export interface Platform {
  getAppInfo(): Promise<AppInfo>
  /** Is the `claude` CLI installed and signed in? Absent where the app cannot tell. */
  checkAgent?(harness?: HarnessId): Promise<{ ok: true } | { ok: false; problem: 'missing' | 'signed-out' }>
  /** The models a coding agent other than Claude offers this account, and each one's effort levels. Absent where the app cannot ask. */
  listModels?(harness: HarnessId): Promise<AgentModel[]>
  /** Opens a terminal that takes the user through signing in to Claude Code. Absent where the app cannot. */
  signInClaude?(): Promise<void>
  /** Electron only: the account's usage as each installed harness (or just `harness`) reports it, read without sending a prompt. */
  probeUsage?(harness?: HarnessId): Promise<AgentEvent[]>
  /** Electron only: a newer release than this one, if any. Asks GitHub at most once a day. */
  checkForUpdate?(): Promise<{ version: string; url: string } | null>
  /** Dogfood mode only: git pull the app's own repo, reinstall dependencies if needed, and restart. Rejects (without restarting) if the pull fails. */
  dogfoodUpdate?(): Promise<DogfoodResult>
  /** Dogfood mode only: notes a surprise about the prompt cache in a file, for whoever is developing the app. */
  reportCacheAnomaly?(anomaly: CacheAnomaly): Promise<void>
  /** Dogfood mode only: the notes recorded so far. */
  cacheAnomalies?(): Promise<CacheAnomaly[]>
  /** Dogfood mode only: time of the checked-out commit and commits behind upstream. */
  dogfoodStatus?(): Promise<DogfoodStatus>
  /** Electron only: tells the app how many agents are mid-turn, so it can ask before quitting. */
  reportBusyAgents?(n: number): Promise<void>
  /** Clones a repository into a fresh per-task checkout; resolves to its path. `skipLargeFiles` leaves Git LFS pointers. */
  cloneRepo(taskId: string, gitUrl: string, upstreamUrl?: string, skipLargeFiles?: boolean): Promise<string>
  /** Pulls an unused pre-made checkout up to date (fast-forward only); `changed` is true if its commit moved. Offline is not an error. */
  updateCheckout(cwd: string, gitUrl: string, upstreamUrl?: string): Promise<{ changed: boolean }>
  /** Stops a clone in progress (its half-made folder is deleted and cloneRepo rejects). Does nothing if none is running. */
  cancelClone(taskId: string): Promise<void>
  /**
   * Called when the connection to the agents is (re)established, with the ids of the tasks whose agent is really running.
   * Only the browser needs this: its event stream can drop (for example when the dev server restarts) and events are lost.
   */
  onAgentsSync?(cb: (runningTaskIds: string[], runningDevServerTaskIds: string[], runningRunTaskIds: string[]) => void): () => void
  /** Streams git's progress lines while a clone runs. Returns an unsubscribe. */
  onCloneProgress(cb: (taskId: string, line: string) => void): () => void
  /** Installs dependencies and assigns a dev-server port. `takenPorts` are the ports of all existing tasks. Progress arrives through onCloneProgress. */
  setupCheckout(taskId: string, cwd: string, takenPorts: number[], phase?: SetupPhase, fastInstall?: boolean, trusted?: boolean): Promise<SetupResult>
  /**
   * New-project wizard, step 1: creates the project's shared history (the planet), looks at the repository to see whether it is a web
   * project and how its dev server is started, and leaves no checkout behind. `planetCreated` is false if the planet already existed.
   */
  /** Every GitHub repository the signed-in `gh` user can see (own, collaborator, organisation). Resolves undefined if not signed in. */
  listGitHubRepos(): Promise<GitHubRepo[] | undefined>
  /** If `gitUrl` is a GitHub fork, the URL of the repository it was forked from. Resolves undefined if it is not a fork or cannot be determined. */
  findForkParent(gitUrl: string): Promise<string | undefined>
  probeRepo(gitUrl: string): Promise<ProjectDetection & { planetCreated: boolean }>
  /** Deletes a planet a cancelled wizard created. Resolves false (and deletes nothing) if checkouts of that repository exist. */
  discardPlanet(gitUrl: string): Promise<boolean>
  /**
   * Switches a project's origin URL. Allowed only if the new repository shares history with the old one; then every checkout
   * is re-pointed at it. Resolves `ok: false` (changing nothing) if the histories are unrelated or the old one cannot be read; rejects if the new URL cannot be fetched.
   */
  changeOrigin(oldUrl: string, newUrl: string): Promise<{ ok: true; updated: number } | { ok: false; reason: 'unrelated' | 'unverifiable' }>
  /** Runs the project's dev server command in the checkout, on the task's port. Its state arrives as `dev_server` agent events. */
  startDevServer(req: { taskId: string; cwd: string; port: number; command: string }): Promise<void>
  /** Stops the task's dev server. */
  stopDevServer(taskId: string): Promise<void>
  /** Runs the project's run command in the checkout. Its output and end arrive as `run_command` agent events. */
  startRunCommand(req: { taskId: string; cwd: string; command: string }): Promise<void>
  /** Stops the task's run command. */
  stopRunCommand(taskId: string): Promise<void>
  /** Inspects a checkout for uncommitted changes, unpushed commits and stashes. With `fetchRemotes`, the checkout first fetches from its planet (local, no network), so that `merged` reflects what the planet last fetched from origin and upstream. */
  getRepoState(cwd: string, targetBranch?: string, fetchRemotes?: boolean): Promise<RepoState>
  /** The files (with their text before and after) that the RepoState +/- counts were calculated from. */
  getRepoDiff(cwd: string, targetBranch?: string): Promise<RepoDiffFile[]>
  /** Updates the project's shared history from its remote unless that happened within the last `minutes`. Resolves true if it did. */
  refreshPlanet(gitUrl: string, minutes: number, upstreamUrl?: string): Promise<boolean>
  /** Deletes a task's working copy from disk. Refuses if it holds unsaved work, unless `force`. */
  removeCheckout(cwd: string, force?: boolean): Promise<void>
  /** Opens a file of a task's working copy in the system's default program for it. */
  openCheckoutFile(req: { cwd: string; path: string }): Promise<void>
  /** Shows a task's working copy in the system file manager (Finder, Explorer, ...). */
  openFolder(cwd: string): Promise<void>
  /** Opens a terminal in a task's working copy: with the configured command (`{path}` is the folder), else the system's standard terminal. */
  openTerminal(cwd: string, command?: string): Promise<void>
  /** Counts open issues in the issues repo and queued/running CI runs in the CI repo. */
  getRepoStats(req: { issuesUrl?: string; ciUrl?: string }): Promise<RepoStats>
  /** CI's verdict on a pushed commit in the CI repo (rejects if it can't be fetched). */
  getCommitCi(req: { ciUrl?: string; sha: string }): Promise<CommitCi>
  /** CI's verdict on several pushed commits of the CI repo at once, keyed by commit (one lookup however many commits; rejects if it can't be fetched). */
  getCommitsCi(req: { ciUrl?: string; shas: string[] }): Promise<Record<string, CommitCi>>
  /** The pull request each of `shas` is part of in the repo at `prUrl` (null for none). Rejects if it can't be fetched. */
  getCommitsPrs(req: { prUrl?: string; shas: string[] }): Promise<Record<string, CommitPr | null>>
  /** CI on the CI repo's default branch head, and which of `shas` that head includes (none unless it passed). Undefined when there is nothing to look at. */
  getDefaultBranchCi(req: { ciUrl?: string; shas: string[] }): Promise<DefaultBranchCi | undefined>
  /** Lists the CI repo's most recent runs, newest first (rejects if its host isn't supported or can't be reached). */
  listCiRuns(req: { ciUrl: string; page?: number }): Promise<CiRunList>
  /** Lists tickets from the repository's issue tracker (rejects if the tracker isn't supported or can't be reached). */
  listIssues(req: IssueQuery): Promise<IssueList>
  /** Lists the repository's pull (GitHub) or merge (GitLab) requests; rejects for any other host. */
  listPullRequests(req: IssueQuery): Promise<PullRequestList>
  /** Files comments on a pull or merge request as a draft review, visible only to the user until they submit it. Needs their own signed-in `gh` or `glab`. */
  createDraftReview(req: DraftReviewRequest): Promise<DraftReviewResult>
  /** The GitLabs the app is signed in to, or has an Application ID for. Absent where the app has no backend. */
  gitlabAccounts?(): Promise<GitLabAccounts>
  /**
   * Starts signing in to the GitLab that `url` (a repository or `https://host`) is on, with `clientId` (remembered) or the
   * one already known. Resolves to the page to open in the browser; the sign-in finishes when GitLab sends the browser
   * back to the app, which `gitlabAccounts` then shows.
   */
  gitlabSignIn?(req: { url: string; clientId?: string }): Promise<{ authorizeUrl: string }>
  /** Signs out of a GitLab (its Application ID is kept). */
  gitlabSignOut?(req: { base: string }): Promise<void>
  /** A one-line, high-level account of what a shell command was for, from a small tool-less Claude run. Costs a model call, so only ask when the user wants to see it. */
  summarizeCommand(req: { command: string; description?: string; output?: string; failed?: boolean; harness: string }): Promise<{ summary: string }>
  /** A short plain-language status of what the agent is doing, from a small tool-less Claude run over a digest of the transcript. Doesn't disturb the running agent. */
  askProgress(req: { context: string; elapsedSeconds: number; harness: string }): Promise<{ answer: string }>
  /** Which conversations match a plain-language query, from a small tool-less run of the given coding agent over a digest of them. The answer is lines of `<task>.<message> | <why>`; it sends conversation excerpts to the model, so only ask when the user chose AI search. */
  askAiSearch(req: { query: string; digest: string; harness: string }): Promise<{ answer: string }>
  /** Stops the task's running agent (its session is kept). Resolves false if nothing was running. */
  /** Gives a task's running agent a message without stopping it. False if it cannot take one now. */
  steerAgent(req: SendPromptRequest): Promise<boolean>
  interruptAgent(taskId: string): Promise<boolean>
  /** Answers a paused agent's permission request (a `approval_request` agent event). Rejects if it is no longer pending. */
  respondApproval(id: string, decision: { allow: boolean; remember?: boolean; message?: string; answers?: Record<string, string> }): Promise<void>
  /** Updates the project's shared repository (its planet) from the remote, then lists the paths of the files committed there. Rejects if it can't be set up. */
  listProjectFiles(gitUrl: string): Promise<string[]>
  /** Finds literal text in the text files of the project's shared repository (as last updated by listProjectFiles). */
  searchProjectContent(req: ContentSearchRequest): Promise<ContentSearchResult>
  /** One file as committed in the project's shared repository. Read-only. */
  readProjectFile(req: { gitUrl: string; path: string }): Promise<FileRead>
  /** The files in a task's checkout: tracked ones plus new ones that aren't ignored. */
  listCheckoutFiles(cwd: string): Promise<string[]>
  /** The newest commits: of the project's shared repository (updated from the remote first), or of a task's checkout. */
  getHistory(source: HistorySource): Promise<History>
  /** The message and changed files of a commit that getHistory listed. */
  getCommit(req: HistorySource & { sha: string }): Promise<CommitDetail>
  /** Asks a throwaway, tool-less run of the coding agent what that commit changed. */
  summarizeCommit(req: HistorySource & { sha: string; harness: string }): Promise<{ summary: string }>
  /** Finds literal text in a task's checkout, including uncommitted edits. */
  searchCheckoutContent(req: { cwd: string; query: string; matchCase: boolean }): Promise<ContentSearchResult>
  /** One file in a task's checkout, as it is on disk now. */
  readCheckoutFile(req: { cwd: string; path: string }): Promise<FileRead>
  /** Saves text over a file in a task's checkout. Reports a conflict (writing nothing) if the file changed since `baseVersion`, unless `force`. */
  writeCheckoutFile(req: { cwd: string; path: string; text: string; baseVersion: string; force?: boolean }): Promise<FileWriteResult>
  /** Sends a prompt to the task's agent session (rejects if busy or no checkout). */
  /** Saves a pasted or dropped file (base64) in the checkout where the agent can read it; resolves to its checkout-relative path. */
  attachFile(req: { cwd: string; name: string; data: string }): Promise<{ path: string; name: string; size: number }>
  sendPrompt(req: SendPromptRequest): Promise<void>
  /** Sends one anonymous usage report (see src/model/telemetry.ts). Resolves true only if it was accepted; absent where the app cannot send. */
  sendTelemetry?(report: ClientReport): Promise<boolean>
  /** App state as JSON text, or null on first run. */
  loadState(): Promise<string | null>
  saveState(json: string): Promise<void>
  /**
   * Set where several clients may share the state (the browser, and Electron in remote mode): see src/platform/sync.ts.
   * `connect` gives it the app's state and a way to apply others' changes; only the leader runs background work.
   */
  shared?: {
    connect(source: () => object, apply: (ops: import('../../electron/stateOps').Op[]) => void): void
    isLeader(): boolean
    /** How many others were sharing the state when it was loaded. */
    peers(): number
  }
  /** Streams raw agent events (Claude stream-json plus `process_exit`). Returns an unsubscribe. */
  onAgentEvent(cb: (taskId: string, event: AgentEvent) => void): () => void
}
