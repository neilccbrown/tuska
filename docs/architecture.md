# Architecture

A map of how the pieces fit together and why they are shaped this way. For setup and usage see the
[README](../README.md).

## Overview

```
 Vue 3 interface (src/)                      host: does everything that touches the machine
┌───────────────────────────┐   Platform    ┌─────────────────────────────────────────────────┐
│ components/  model/       │◄─────────────►│ Electron main process      (electron/main.ts)   │
│ (pure logic, unit-tested) │  interface    │   — or —                                        │
└───────────────────────────┘ (src/platform)│ dev backend over HTTP+SSE  (server/dev-server.ts)│
                                            └──────────┬──────────────────────────────────────┘
                                                       │ both use the same modules in electron/
              git · npm · claude -p · gh · local MCP approval server · dev-server port guard
```

**The `Platform` seam.** The interface never imports Electron or Node. It talks to the host only through the
`Platform` interface in [`src/platform/types.ts`](../src/platform/types.ts): clone a repository, set up a checkout,
send a prompt, answer an approval, read repository state or GitHub status, load and save state, and subscribe to agent
and progress events. There are two implementations: Electron IPC (`electron.ts`) and an HTTP client for the dev
backend (`web.ts`). That is what lets the same interface run in Electron now and in a browser later.

**One backend, two entry points.** `electron/agent.ts`, `planet.ts`, `setup.ts`, `approvals.ts`, `forge.ts`, `github.ts`, `gitlab.ts`,
`state.ts` and `ports.ts` are plain Node modules. `electron/main.ts` exposes them over IPC; `server/dev-server.ts`
exposes the same calls over HTTP (commands) and Server-Sent Events (progress and agent output).

## Agent runs

A coding harness is a *backend* (`electron/backends/types.ts`): it starts one prompt's run, reports what the agent says as
harness-neutral events, and says what it can do (`capabilities`: usage meter, cost, slash commands, approvals, inline images).
`AgentRunner` in `electron/agent.ts` does what is common to all of them (one run per task at a time, interrupts, noticing a
push). Claude Code is the only backend so far (`electron/backends/claude.ts`).

Each prompt starts one `claude -p --output-format stream-json` process in the task's checkout. Conversations continue
across prompts and restarts with a session id the app generates (`--session-id` the first time, `--resume` afterwards),
which is saved with the task.

The backend translates its raw stream (`translateClaudeEvent`) into the events in
[`electron/agentEvents.ts`](../electron/agentEvents.ts): `session`, `text`, `thinking`, `tool_start`, `tool_end`, `quota`,
`result`, `suggestion` (Claude's predicted next prompt, which follows the `result`), plus the host's own `approval_request`, `process_exit`, `dev_server` and `remote_updated`. Only these cross to the
interface, which never sees Claude's wire format. [`src/model/events.ts`](../src/model/events.ts) turns them into typed
transcript items (text, thinking, tool calls with their results matched back by id and a diff for edits, a per-run summary,
and so on). [`src/model/display.ts`](../src/model/display.ts) decides whether each kind of item is shown, folded or hidden.

### Coding agents (harnesses)

A project chooses its coding agent (Settings, AI tab); each new task takes that choice and keeps it, because a session
belongs to one agent. `HARNESSES` in `electron/agentEvents.ts` lists them with their `capabilities`, and the interface
hides what an agent lacks (there are no slash commands for Copilot). Model and effort are kept per agent: Claude's are fixed lists, and the others
are asked for theirs (`listModels`), so an agent that offers no choice shows no dropdown.

- **Claude Code** (`electron/backends/claude.ts`): one `claude -p` process per prompt, as above.
- **GitHub Copilot** (`electron/backends/copilot.ts`): one Copilot CLI process per prompt, through
  `@microsoft/copilot-sdk`, started with `RuntimeConnection.forSpawnedStdio` so it gets the task's own scrubbed environment
  (`buildEnv('copilot')`: Copilot's sign-in variables, none of Claude's or the clouds') and working directory. The session id
  The app does not ship the Copilot runtime (about 250 MB per platform; `electron-builder.yml` leaves the
  `@microsoft/copilot-sdk-<platform>` packages out): it runs the user's own CLI, from `COPILOT_CLI_PATH` or `copilot` on the
  PATH, as it does `claude` for Claude Code. Each agent's install link and path variable are in `HARNESSES`, and the startup
  banner shows them when an agent in use is missing or signed out. The session id
  the app generates is passed to `createSession` and then `resumeSession`. The SDK is loaded only when a Copilot task runs.
  Its permission callback allows reads and writes inside the checkout, and asks through the same approval card for
  everything else (`ApprovalBroker.beginDirectRun`, the no-MCP counterpart of `beginRun`). It reports no usage meter, cost or
  slash commands, and the platform's tool names are mapped to Claude's (`bash` to `Bash`) so the transcript reads the same.

- **OpenAI Codex** (`electron/backends/codex.ts`): one `codex exec --json` process per prompt (`codex exec resume` for later
  ones), with the prompt on stdin. Codex chooses the conversation's id itself (the `thread.started` event), so the backend
  reports it in its `session` event and the interface stores it as the task's session id, which is what resume then uses.
  `codex exec` cannot ask the user, so there is no approval card: the sandbox is the whole safety net. By default
  (`workspace-write`) commands may write only inside the checkout and its `.git` (Codex protects `.git` otherwise, which
  would stop it committing) and use the network; `TUSKA_CODEX_SANDBOX=read-only` or `danger-full-access` overrides it, the
  latter removing the sandbox. The app's instructions go in as `developer_instructions`, which a resumed thread keeps from
  when it was made. It reports no usage meter or cost, and its tool calls are named as Claude's are.

- **Pi** (`electron/backends/pi.ts`): one `pi --mode rpc` process per prompt, with the app's session id passed as
  `--session-id`. pi never asks before running a tool, so the backend writes a small extension to a temporary file and loads
  it: it passes every tool call back to the app, which allows reads and writes inside the checkout (not into `.git`) and
  shows the approval card for everything else. The prompt is not sent unless that extension has announced itself. There is
  no sandbox, so an allowed command can do anything you can. The repository's own `.pi` settings and extensions are not
  loaded (`--no-approve`); your own are. pi uses whichever model you have set up in it, and reports a dollar cost, which the
  task list shows as dollars. Anthropic does not allow a Claude subscription to be used from other agents, so use an API key
  or another provider; `ANTHROPIC_OAUTH_TOKEN` is not passed through to it.

To add another: implement `AgentBackend`, translate its output into the events above, add it to `HARNESSES`, and give
`AgentRunner.backend` a case for it.

The app appends a system prompt (`electron/prompts.ts`) asking each reply to end with a `## Verification` section and a
small `<task-meta>` JSON line (state `resolved` / `needs-input` / `incomplete`). Until a task has a title, the prompt also
asks for a short title and description; once it has one the request is left out, and the app ignores any later title, so a
task is named by its first reply and only the user renames it after that. The parser strips those out of the visible text and uses them for the status icon, the task title and the
description.

### Permissions

Agents run with `--permission-mode auto` by default (`TUSKA_PERMISSION_MODE` changes it). When Claude does ask for
permission, the request goes to `electron/approvals.ts`: a local MCP server on `127.0.0.1` handed to the CLI with
`--permission-prompt-tool`. It surfaces an approval card and returns your decision. Two details worth knowing: the server
name must not be `ide` (Claude Code reserves it, and the tool is then "not found"), and the auth token travels in an
environment variable expanded inside `--mcp-config`, never on the command line.

## Shared history: planets and satellites

(The reasoning, and the options rejected, is in [DESIGN_DECISIONS.md](DESIGN_DECISIONS.md).)

A full clone per task was about 570 MB of identical history each. Instead, `electron/planet.ts` keeps one hidden bare
**planet** per project (`checkouts/_planets/<repo>-<urlhash>.git`) and makes each task's checkout a **satellite**: an
independent repository that borrows the planet's objects through git *alternates*, a text file containing a path.

- A satellite has its own branches, stash, config and remote refs. Its `origin` is the real remote, so fetch, pull and
  push never touch the planet; the planet is refreshed from the remote before each new satellite, and in the background
  at most every N minutes (default 10; a global setting with a per-project override; 0 = off) while a project has active
  tasks and the window is in use: visible and focused, with a catch-up check when it returns (`refreshPlanetIfStale`). The +/- counts are measured
  against the planet's tip of the target branch when it is newer than the checkout's own copy (or the checkout lacks it),
  and committed work already merged there (even squashed) is not counted.
- **Remotes.** The planet has `origin` (the project's repository, mirrored into its own branches) and, when the project
  has an upstream that differs from origin, `upstream` (kept under `refs/remotes/upstream/*`, never mixed with the
  planet's branches). Only the planet polls them in the background. A satellite has `origin` and `upstream` too (so an
  agent can pull and push as usual) plus `planet`: the local bare repository, with a push URL that can only fail, which
  it fetches from (`planet/upstream/*`) without touching the network. A target branch such as `upstream/main` is read
  from the planet's tip when the checkout has not fetched it, so a fork whose own `main` lags behind upstream is judged
  correctly. The project's upstream URL is passed with every clone and planet refresh; a changed upstream is applied at
  once, and existing checkouts gain the remotes on the next refresh. Clearing the upstream removes it from the planet but
  leaves checkouts' `upstream` remote alone.
- It uses plain paths, not hard links or worktrees, so it does not depend on filesystem features and works across
  drives. (Worktrees were rejected because they share branches, the stash and config, which breaks per-task "unsaved work"
  checks and lets one task affect another. See `DESIGN_DECISIONS.md`.)
- **The planet must never lose objects.** It keeps reflogs and has pruning, reflog expiry and auto-gc switched off, and
  it is fetched without `--prune` (deleting a ref deletes its reflog, which is what keeps rewritten history alive). This
  is tested against `git gc`, `gc --prune=now` and `git prune` after an upstream force-push.
- A damaged planet is moved aside and rebuilt. A deleted planet is rebuilt before the next prompt, which heals every
  satellite, because objects are content-addressed. `detachFromPlanet` makes a satellite self-contained.
- **Changing a project's origin** (Project settings → Git remotes, `changeOrigin` in `electron/agent.ts`) is allowed only
  if the new repository shares a root commit with the old one (the same repository under another URL, or a fork or move
  of it). The new URL gets its own planet (the path is keyed by URL); each existing satellite whose `origin` was the old URL
  is re-pointed with `remote set-url`, and the new planet is put *first* in its `alternates` file (so `repairSatellite`
  still finds the planet that matches its origin) with the old planet kept second, because the satellite may hold refs to
  objects only the old one has. The old planet is never deleted. Unrelated histories, or an old repository that cannot be
  read to compare, are refused and a planet made for the attempt is removed again.
- The planet is never a valid working directory for an agent or for repository inspection. The one exception is reading a
  branch tip from it (`withPlanetTip`), which is read-only and only for planets inside `_planets`.

## Setting up a checkout

After cloning, [`electron/setup.ts`](../electron/setup.ts) prepares the checkout before the agent may use it:

1. **Install.** The package manager and a *frozen* command come from the lockfile (`npm ci`, `yarn install
   --frozen-lockfile` or `--immutable`, `pnpm install --frozen-lockfile`, `bun install --frozen-lockfile`; `npm install
   --no-package-lock` when there is no lockfile), so no lockfile is rewritten. Anything an install modified in a tracked
   file is put back, and new files it created are hidden through the checkout's own `.git/info/exclude`, so nothing it
   does can be committed. The user's npm configuration is respected.
2. **A dev-server port**, for web apps (a known dev-server framework plus a `dev`/`serve`/`start` script). Ports come
   from 5400–5999, unique across every task and project (archived ones included). The check binds each loopback address
   separately, because binding the wildcard address succeeds on macOS even while something holds the port on `127.0.0.1`
   or `::1`.
3. **Making dev servers use it without editing source.** Projects often hard-code a port in a `package.json` script
   (`vite --port 8081`), which neither an environment variable nor an extra flag overrides.
   [`electron/port-guard.cjs`](../electron/port-guard.cjs) is loaded into the agent's Node processes
   (`NODE_OPTIONS=--require …`) and, when the process is a known dev server, rewrites the port in its arguments. It does
   nothing unless `TUSKA_PORT` is set, never throws, and writes nothing to disk. The agent also receives `PORT`,
   `TUSKA_PORT` and a note in its system prompt.
4. **Starting the dev server.** When setup finishes for a web app, the task's dev server is started on its port by
   [`electron/devserver.ts`](../electron/devserver.ts) (not by the agent). The command belongs to the *project*
   (`Project.devCommand`): the first task asks once, with the project's own scripts as suggestions (`npm run dev`,
   ...), and every later task runs the remembered command on its own port. An empty command means "don't start one".
   It runs through the shell in the checkout with the same environment and guard as the agent, in its own process
   group so Stop kills what npm started. Status (`running` once the port accepts connections, `stopped`, `failed` with
   the end of the output) travels as `dev_server` agent events; the backend's SSE `hello` lists the running servers so
   a reloaded page can pick them up again. Servers are stopped when their task is archived and when the app quits.

## Persistence

The renderer owns the application state and saves it as one JSON file through `Platform.saveState` (debounced, written
atomically by the host; a corrupt file is moved aside, not deleted). On load, anything that was in flight when the app
closed is repaired: running tasks are marked interrupted, a clone that was cut short is marked failed, a setup that was
cut short is marked usable-with-a-warning, and open approval questions are cancelled. Older saved shapes are migrated
([`src/model/persist.ts`](../src/model/persist.ts)). The repair is skipped when another client is sharing the state, since
nothing was closed.

### Several clients

Every browser of a dev backend (and, in [remote mode](LAN_RUNNING.md), the Electron window) shares the state. A client does not
save the whole of it: [`src/platform/sync.ts`](../src/platform/sync.ts) sends the differences from what the server has
([`electron/stateOps.ts`](../electron/stateOps.ts); lists are merged by each item's `_k` or `id`), and
[`electron/stateHub.ts`](../electron/stateHub.ts) applies them to its copy and passes them on. A client that had missed something is
sent the whole state back and keeps its unsent changes on top.

The hub also names one client the **leader**. Only the leader reads agent events and runs background work (finishing tasks, queued
prompts, pools, repository refreshes); the rest mirror it. Anything new in the store that acts on its own, rather than because the
user did something, must check `leading()`, or it will happen once per open window. Without remote mode, Electron has one window
and saves through IPC as before.

### Two places for state

State is deliberately split by how much losing it would hurt:

- **Project data** (projects, tasks, transcripts) is saved by the host as the JSON file above. It is what the user would
  be upset to lose, so it is written atomically and a corrupt file is moved aside.
- **UI preferences** (theme, pane widths, which projects are folded, central settings such as the auto-fetch interval) live
  in the renderer's `localStorage`, under keys starting `tuska.`. Losing one costs a click, and it needs no round trip
  through the host. This also works unchanged in the web build.

Rules for the second kind: use the helpers in [`src/model/uiPrefs.ts`](../src/model/uiPrefs.ts) rather than calling
`localStorage` directly (they never throw, so unavailable storage just means "not remembered"); validate the shape of
anything read back; and never put project or task data there. A preference that should follow a project belongs on the
project itself, in the saved state.

## Usage and cost

Claude's `rate_limit_event` reports your account's utilization of the 5-hour and 7-day windows, in whole percent, and
when they reset. [`src/model/usage.ts`](../src/model/usage.ts) shows that exactly (with a burn rate). Per-task figures are
*estimates*: the window's size in dollars is not published, so the app learns "points per dollar" from how far the meter
moves across consecutive clean runs (no overlap, same window, runs close together) and shows dimmed dollars until it has
seen enough. Claude's `total_cost_usd` is cumulative for a session, so per-run costs come from
`model_usage_since_last_result`.

## Anonymous usage statistics

The app counts a few things locally ([`src/model/telemetry.ts`](../src/model/telemetry.ts): tasks created and archived, by Done
or by the archive action, prompts per archived task, task length in minutes, Contribute / Run / Engage use, sessions and
active minutes, a few feature counters). Counting always happens. Unless the user has opted out (Settings > Telemetry, on by
default), the counts are sent to a Cloudflare Worker ([`stats-worker/`](../stats-worker/README.md)) on launch and then at most
once a day, and what was sent is forgotten once the Worker accepts it.

- **No stable id.** Reports cannot be linked to each other or to a person, which is what keeps them anonymous rather than
  merely pseudonymous. The only id is a random one per report, kept by the Worker for a week so a retried send is not
  counted twice. So there is no unique-user count, only reports per day.
- **One schema, enforced twice.** [`electron/telemetrySchema.ts`](../electron/telemetrySchema.ts) lists every field (numbers,
  a fixed set of feature names, no free text). The host refuses to send, and the Worker refuses to store, anything that
  does not pass `validateReport`. A new field means changing that file, the Settings text and the Worker's table together.
- **Sent from the host, not the page.** The page's CSP only allows its own origin, so the interface hands the report to the
  host (`Platform.sendTelemetry`), which adds the app version, OS family and architecture (never the OS version) and posts it.
  Country comes from Cloudflare at the edge; the Worker never reads or stores the address.
- **Where to.** `DEFAULT_TELEMETRY_URL` in `electron/telemetry.ts` (empty until the Worker is deployed, in which case nothing
  is sent), or `TUSKA_TELEMETRY_URL`. Plain http is refused except to localhost. The built-in address is used only by the
  packaged app: the dev server (so also `npm run dogfood`) and Electron run from source send nothing unless
  `TUSKA_TELEMETRY_URL` is set deliberately.

## GitHub and GitLab status

[`electron/forge.ts`](../electron/forge.ts) finds the host a remote belongs to ([`detect.ts`](../electron/detect.ts):
github.com by name; with GitLab on, gitlab.com by name and any other host by asking it for `/api/v4/version`, remembered per host) and hands the
work to that host's `Forge` (`github.ts` via `gh`; `gitlab.ts` through the user's sign-in from `gitlabAuth.ts` (OAuth with PKCE in the browser, see docs/PARKED_WORK.md), else `glab`, else anonymously; GitLab is on by default, switched off with `TUSKA_GITLAB=0` (`features.gitlab` in `detect.ts`); it has not yet been tried against a real private instance). Issues and CI may be on different hosts
(upstream on one, a fork on another). GitLab pipelines are mapped onto the shape of GitHub workflow runs so the same
rules (stuck runs, runs superseded by a newer push) classify both. For such remotes, the backend counts open issues (in the upstream repository if there is one, since forks usually have
none) and queued or running CI runs (on the origin), through `gh` when available. Polling is adaptive
([`src/model/polling.ts`](../src/model/polling.ts)): rare when idle, frequent while a run is live or just after the agent
pushes. A push is detected by a new "update by push" entry in the reflogs of the checkout's remote-tracking refs after a
run, so it works however the push was made, and fetching or pulling does not count. Runs queued for over a day are treated as stuck and not counted.

## Issue browser

Choosing "Fix ticket / issue" for a new task opens a ticket browser in the right pane (search, open/closed filter,
paging). "Fix this one" puts the ticket's key, title and URL in the prompt box; the user reviews and sends it. Tickets
come from [`electron/issues.ts`](../electron/issues.ts), where each tracker is one `IssueTracker` (`supports(url)` and
`list(query)`) returning tracker-neutral `Issue`s, so the UI, the platform bridge (`listIssues`) and the dev backend
(`POST /api/issues`) are unchanged when a tracker is added. GitHub is live (GitLab exists but is switched off, see above); to add Jira, implement
the interface and append it to `trackers` (`supports` may be async, as GitLab's is, because it may need to ask the host). A GitHub page can't be embedded in the app (it forbids framing, and the
browser build couldn't script it anyway), hence our own list.

## CI run browser

Choosing "Address CI failure" opens the recent CI runs, newest first, in the right pane: origin's, with upstream's below
when the project has one. Each run shows whether it passed, and failed ones have a tickbox; the "Fix" button below the
lists puts each ticked run's name, branch, commit and URL in the prompt box for the user to review and send. Runs come from `listCiRuns` in
[`electron/forge.ts`](../electron/forge.ts) (`POST /api/ci-runs` in the dev backend).

## Security model

- The browser dev backend binds to `127.0.0.1`, rejects unexpected `Host` and `Origin` headers, and requires a custom
  header that other web pages cannot send without a CORS preflight. It has no login and must not be exposed.
- Requests that name a directory are checked to be inside the checkouts folder and not inside `_planets`. Git URLs and ids
  are validated before they reach a command line.
- The approval server is loopback-only with a per-run token that dies with the run.

## Testing

Unit tests (Vitest) cover the pure logic and the backend against real git repositories and real `npm`. Browser tests
(Playwright) drive the real app against `tests/fixtures/fake-claude.mjs`, a stand-in `claude` with canned output, so no
test calls the real API. See [`tests/README.md`](../tests/README.md).
