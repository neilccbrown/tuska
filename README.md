# Tuska

> **Status: early and experimental.** This is a working prototype, built quickly and still changing. It runs real
> agents on your machine; please read [Security and privacy](#security-and-privacy) before pointing it at a repository
> you do not trust.

Run several [Claude Code](https://docs.claude.com/en/docs/claude-code) agent tasks side by side across your projects,
from one window. Each task works in its own checkout of the project, so tasks never trip over each other.

```
┌───────────────────────────┬──────────────────────────────────────────────┐
│ + New project             │  Strype / Fix issue 1140                     │
│ 5h ▓▓▓▓░░ 41% · resets in │  Fixes the localisation bug on "My project". │
│   2h 10m · 16%/h          │  ─────────────────────────────────────────── │
│ ▾ STRYPE   12 open issues │  you:   Please fix issue 1140 …              │
│     ✓ Fix issue 1140 ~3%  │  ▶ Bash  ▶ Read  ▶ Edit   (click to expand)  │
│     ? Add menu tests  ~1% │  Claude: I found the cause in …              │
│     ⟳ Refactor store      │  ┌ Verification ───────────────────────────┐ │
│ ▸ Archived (4)            │  │ Ran the unit tests (all pass) …         │ │
│                           │  └─────────────────────────────────────────┘ │
└───────────────────────────┴──────────────────────────────────────────────┘
```

*(Illustrative sketch, not a screenshot.)*

## What it does

- **Projects and tasks.** Each project is a Git remote (and, optionally, an upstream repository where issues live).
  Each task is one conversation with an agent, in its own checkout, with a status icon: running, awaiting input,
  done, or error.
- **A real Claude Code session per task.** It drives your installed `claude` CLI (`claude -p`), so it uses your own
  login and settings. Sessions are saved and resume across restarts.
- **Cheap checkouts.** Each project keeps one hidden copy of its full history (the "planet"); each task's checkout (a
  "satellite") borrows from it, so a new task starts in about a second and costs only its working files.
- **Ready to work.** After the checkout, dependencies are installed (`npm ci`, or the yarn/pnpm/bun equivalent) without
  ever changing a tracked file, and web apps get their own dev-server port, unique across every project and task, even
  if the project hard-codes one. The dev server is started for you too: the first task asks how (your project's
  own scripts are suggested), and the answer is remembered for every task in that project.
- **A readable transcript.** Tool calls fold into small chips, edits show as diffs, the agent's account of how it
  verified its work is split out, and replies are rendered as Markdown. What is shown or folded is one small
  config file ([`src/model/display.ts`](src/model/display.ts)).
- **You stay in control.** Actions an agent is not allowed to take on its own appear as an approval card (allow once,
  allow for this task, deny). Archiving a task warns you first if its checkout has uncommitted or unpushed work.
- **Usage at a glance.** A meter shows your Claude 5-hour and 7-day usage, with a reset countdown and burn rate, and
  each task shows an estimated share of the 5-hour window.
- **Project status.** Open issues and queued or running CI runs (GitHub), refreshed faster while a run is live or right
  after the agent pushes.
- **Desktop or browser.** The interface runs in Electron today and in a plain browser (backed by a small local
  server), through one narrow `Platform` interface.

## Requirements

- **Node.js 22.12 or newer**, and npm.
- **git**.
- **The [Claude Code CLI](https://docs.claude.com/en/docs/claude-code)** (`claude`) installed and logged in.
- Optional: the [GitHub CLI](https://cli.github.com/) (`gh`), logged in, for the issues and CI status line. Without it
  the app falls back to GitHub's anonymous API, which is heavily rate-limited, and polls more slowly.
- Developed and tested on **macOS**. Linux should work. **Windows is untested.**

## Quick start

```sh
git clone https://github.com/neilccbrown/tuska.git
cd tuska
npm ci

npm run dev            # in a browser: http://localhost:5173 (starts a local backend on 127.0.0.1:8787 too)
npm run dogfood        # like `dev`, plus a "Dogfood" button that git-pulls Tuska's own checkout and restarts it
npm run dev:electron   # in Electron, with hot reload
npm start              # build, then run the production build in Electron
```

**Dogfooding.** If you run Tuska from a checkout of its own repository, start it with `npm run dogfood`. The sidebar then
has a **Dogfood** button: it runs `git pull --ff-only` (never merging or discarding anything; a diverged branch shows
git's error and leaves the app running), reinstalls dependencies if `package.json` or the lockfile changed, and
restarts the backend and Vite so the new code is picked up. A restart stops any agents that are mid-run, so you are asked
first if there are any.

Then in the app:

1. **+ New project**: paste an `https://`, `ssh://` or `git@host:owner/repo.git` URL (local paths and `file://` are refused, so a task cannot read repositories elsewhere on the machine). Optionally add an upstream URL if issues
   live in a different repository (for example, you work on a fork).
2. Hover the project and click **+** to start a **task**. Choose a type, edit the pre-filled prompt, and press
   Enter.
3. Right-click a task to **archive** it (its working copy is deleted unless there is unsaved work, in which case you are asked). Right-click a project to edit its URLs.

## Configuration

All optional.

| Variable | Default | Effect |
| --- | --- | --- |
| `TUSKA_PERMISSION_MODE` | `auto` | How agents decide whether they may run something: `auto` (a classifier approves routine actions), `acceptEdits` (stricter: only edits and a short list of read-only commands run unprompted, everything else goes to an approval card), `manual`, `plan` or `dontAsk`. `bypassPermissions` is deliberately not accepted. |
| `TUSKA_IGNORE_INSTALL_SCRIPTS` | unset | `1` adds `--ignore-scripts` to the dependency install. Your own npm configuration (for example `ignore-scripts=true`) is always respected. |
| `TUSKA_SANDBOX` | unset | `1` runs the agent's shell commands inside Claude Code's OS sandbox (Seatbelt on macOS, bubblewrap on Linux/WSL2): writes only inside the task's checkout and temp folder, no reading of `~/.ssh`, `~/.aws`, `~/.config/gh` and similar, network only to git hosts and package registries (add more with `TUSKA_SANDBOX_DOMAINS`, comma-separated). `git` and `gh` run outside it so pushes keep working. It does not cover Claude's file tools, MCP servers or hooks, or the installs and dev servers the app starts. If the sandbox cannot start the run fails rather than going unsandboxed. |
| `TUSKA_TRUST_PROJECT_CONFIG` | unset | By default agents read Claude Code settings from your own files only. A repository's own `.claude/settings.json` hooks and `.mcp.json` servers would otherwise run on your machine as soon as an agent starts in its checkout (`claude -p` shows no trust prompt). The repository's `CLAUDE.md` still applies. `1` lets agents use the repository's settings too; only do that if you trust every repository you add. |
| `TUSKA_ENV_PASSTHROUGH` | unset | Programs the app starts (agents, dependency installs, dev servers) get an allow-listed environment, not everything the app was launched with, so tokens in your shell (`NPM_TOKEN`, cloud keys, ...) are not readable by a repository's scripts. List extra variables a project needs here, comma-separated: exact names or prefixes ending in `*`, e.g. `NPM_TOKEN,MYCORP_*`. See `electron/env.ts` for what is passed by default. |
| `CLAUDE_BIN` | search `PATH` | Path to the `claude` executable. |
| `TUSKA_DATA` | `~/.tuska-dev` | Data directory for the **browser dev backend** (`npm run dev`). |
| `TUSKA_SERVER_PORT` | `8787` (a free port inside a Tuska task) | Port of the dev backend. |
| `TUSKA_WEB_PORT` | `5173` (`TUSKA_PORT` inside a Tuska task) | Port of the Vite dev server. |
| `TUSKA_DEVTOOLS` | unset | `1` opens Chromium DevTools when Electron starts (F12 or Cmd/Ctrl+Shift+I toggles them anyway). |

## Where things are stored

| | Electron | `npm run dev` (browser) |
| --- | --- | --- |
| App state (projects, tasks, transcripts, session ids) | `state.json` in Electron's per-user data folder (`~/Library/Application Support/tuska/` on macOS) | `~/.tuska-dev/state.json` |
| Checkouts | `checkouts/<repo>/<task>/` in the same folder | `~/.tuska-dev/checkouts/…` |
| Shared history ("planets") | `checkouts/_planets/` | `~/.tuska-dev/checkouts/_planets/` |

The two are deliberately separate. Deleting a task's folder is always safe. **Do not delete `_planets` by hand while
tasks exist**: they borrow history from it. (If you do, the app rebuilds it before the next prompt.) See
[docs/architecture.md](docs/architecture.md#shared-history-planets-and-satellites).

## Security and privacy

This tool runs AI agents and project scripts **on your computer, with your permissions**. In particular:

- **Agents can run commands.** With the default `auto` permission mode, Claude's classifier decides whether routine
  commands run without asking you. In testing it let through commands like `gh issue view` and `pkill` unprompted. Set
  `TUSKA_PERMISSION_MODE=acceptEdits` if you want to approve anything beyond edits yourself.
- **New tasks install dependencies automatically**, which can run package install scripts, unless your npm
  configuration disables them. Only add repositories you trust.
- **The browser dev backend has no login.** It binds to `127.0.0.1` only and rejects requests with an unexpected
  `Host` or `Origin` header or without the app's custom header, but it can clone repositories and run agents. Do not
  expose it to a network.
- **Network use.** Conversations go through your `claude` CLI, to Anthropic, as they would in a terminal. Project status
  calls GitHub (through `gh`, or anonymously). This project adds no telemetry.
- **Usage figures are estimates.** Claude reports 5-hour and 7-day usage for your whole account, in whole percent; the
  per-task figures are estimated from token cost.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Development

```sh
npm test                 # unit tests (Vitest), about a second
npm run test:e2e         # browser tests (Playwright, using your installed Google Chrome)
npm run test:all         # both
npm run build            # type-check and build the interface
npm run build:electron   # compile the Electron main process
npm run typecheck:server # type-check the dev backend
```

The tests never call the real Claude: `tests/fixtures/fake-claude.mjs` is a stand-in `claude` that prints canned
output, and projects are cloned from local fixture repositories. The browser tests run their own copy of the app on
different ports (5273 and 8887), so they can run alongside `npm run dev`. See [tests/README.md](tests/README.md) and
[CONTRIBUTING.md](CONTRIBUTING.md).

### Project layout

```
src/            the Vue 3 interface
  components/     panes, task list, chat view, transcript items, dialogs
  model/          state, transcript parsing, usage, persistence (pure logic, heavily unit-tested)
  platform/       the one interface to the host: Electron IPC or the browser dev backend
electron/       main process and everything that touches git, processes and the network
server/         the small HTTP + SSE backend that stands in for Electron in a browser
tests/          unit tests, Playwright tests, and the fake claude
docs/           architecture notes
```

## Known limitations

- Early prototype; expect rough edges and breaking changes to saved state.
- Installers (macOS, Linux, Windows) are built by CI as downloadable artifacts, but they are unsigned and unnotarised, so expect OS warnings on first launch. `npm run package` builds one locally into `release/`.
- Windows is untested, and the Windows paths in the code (shell launching, long paths) have not been exercised.
- Issues and CI status work for GitHub remotes only.
- One user, one machine: no accounts, no sync.
- Each task keeps its own `node_modules`, which can be large (about 600 MB for the project this was built around).

## License

[MIT](LICENSE) © 2026 Neil Brown and contributors.
