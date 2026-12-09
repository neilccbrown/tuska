<img src="public/favicon.png" width="64" align="left">

# Tuska

Tuska is an experimental IDE for programming via AI (primarily Claude) sessions that are organised by **project** and **task** (where tasks belong to a project).  In concrete details:

 - A **project** is a remote Git repository (or origin/upstream pair).
 - A **task** is a git clone of that repository + an AI session for that clone.

The intention is that tasks are quite short-lived, and you continually start new tasks for each separate change you want to make.

## How to use Tuska

<img src="docs/images/screenshot-processed.png" alt="Screenshot of Tuska" width="100%">

First add a project, which requires entering the Git remote URL(s), describing how you send changes (e.g. pushing to main, or opening PRs).

Then you can add a task, which gives you a new AI session in a fresh checkout of that project.  Once that session is doing something, you might want to work on another task in parallel, so you can add another new task, giving you separate checkout of the project, with a separate AI session, to work on an independent feature.  Thus the tasks are isolated from each other for easy parallel working.  Alternatively, if you prefer not to work on a different task in parallel, you can use the Engage button to use the AI to discuss the change you've been making or learn more about the implementation details of your project.

When you are happy with the changes made in your task, you click the "Contribute" button, which sends a (configurable) prompt to commit and push the changes.  Then if you click "Done" it will automatically archive the task once a (configurable) condition is met (e.g. CI passes for that commit, or the PR is opened).  Then it's on to the next task.

## Notes

You need to already have a coding harness such as Claude installed (for Claude, the "claude" command on your path), and already logged in/authorised.

> **Status: early and experimental.** This is a working prototype, built quickly and still changing. It runs real
> agents on your machine; please read [Security and privacy](#security-and-privacy) before pointing it at a repository
> you do not trust.

Below are some questions you might have and their answers.

## What features does/will Tuska support?

Tuska currently has quite a limited focus that suits me specifically:
 - A focus on Claude Code CLI.  In theory Copilot, Codex and Pi are supported, but I've not tested them with real models.
 - Support only for locally-run agents, not cloud-run.
 - Issues and CI support only support Github, not yet Gitlab or other systems.
 - A focus on projects which use CI for running tests.
 - Centres around use of Git (and only Git, no other VCS).
 - No support for task sync between devices.
 - Focus on small-team or solo projects with rapid AI-based development.

I may or may not generalise some of this in future.

## How exactly are tasks kept separate?

Each task is a separate clone of the project, so each task has a separate working directory.  If the project uses npm, the AI automatically tries to give each project a unique port to run dev servers (and e2e tests) on, so you can test each task separately.  (In future I'd like to have a more codified way to do this without needing AI to poke your source code.)

This does mean each task takes up a chunk of disk space.  When you are finished with a task and Archive it, the working copy is deleted (and only the AI session chat is retained), so the cost is only for each active (non-archived) task.

## Can't I do all this with command line Git and multiple terminal windows already?

Sure, nothing here is new by itself.  This system is just trying to make my common workflow patterns faster and more automated.  The manual method was to make a new clone or forever be switching branches and stashing changes; now I click a "New task" button and can easily switch between tasks and remove them once complete.  I find it simpler to work with new clones than with new local branches.  You can still push to different remote branches if you tell the AI to do so.

## Isn't this very similar to the existing tool X?

Quite possibly.  I designed what I wanted in a few days without looking around at other tools first.  To borrow a quote: ["a couple of months in the lab can save a couple of hours in the library"](https://en.wikiquote.org/wiki/Frank_Westheimer).  One widely predicted effect of AI coding is personalised software, and Tuska is my personalised software.  But maybe you'll find it useful, or at least interesting.

## Where and why did the project originate?

I had been finding traditional IDEs to be less useful for me in the age of AI coding.  They didn't suit the workflows I had fallen into (whether or not those workflows are wise...).  I went to [Dagstuhl seminar 26492](https://www.dagstuhl.de/26492) and went to a session focused on tool building.  With encouragement from Bonita Sharif, and in discussion with Martin Kropp (and later on, Alexandre Bergel and Fabian Beck) I started creating Tuska.  It only took about two hours until I was "dogfooding" (developing Tuska inside itself) and I think this can be useful for me for now.

## Where did the name Tuska come from?

I wanted to call this something like "Tasker" but those names were already taken.  Tuska sounds similar but wasn't taken, and who doesn't like tusked animals?  Googling revealed that Tuska is the Finnish word for terrible pain, which seemed like an ideal name for a tool I'd make.  I'm not precious about pronunciation; I pronounce it like busker, but tooska also works.

## And the ghastly icon?

I asked the AI for an icon and it was rubbish at it.  But along the way I discovered ["Head of a Walrus"](https://en.wikipedia.org/wiki/Head_of_a_Walrus) which is a notoriously bad drawing of a Walrus from 1521.  Wikipedia says "The drawing is generally considered as not successful; and is viewed as a curious attempted depiction that is neither aesthetically pleasing nor anatomically true to life" which again felt ideal for a tool I'd make.

Plus, the idea of someone who once briefly saw a dead walrus and drew a bad picture of what they imagined it looked like when it was alive in order to convey it to others seemed like a suitable metaphor for AI coding.

(Oddly, this is not the only [famous misrepresentation of a dead walrus](https://www.bbc.co.uk/news/uk-england-london-67882583).)

## Are you a big AI proponent?

No.  I think we need better legislation on its environmental effects, and I worry about its societal effects.  But as someone who develops software as part of their job, it seems clear that unless AI is banned for coding (which I wouldn't object to) or becomes punitively expensive (remains to be seen), that's how we have to work if we don't want to be left behind.  For my software development work using AI for small team and solo projects as it stands right now, this tool suits me on most of my projects.  The tool may well not suit my needs in another few months as things continue to change, and it may or may not suit you at all.

## Are you an AI coding expert?

Absolutely not.  I'm still fumbling around trying to understand all of it.  I feel like many others are in the same boat.

## Can you add these ten features, or accept my PRs for them?

Probably not.  Software infamously has a lifecycle of adding features until it collapses under its own weight, followed by someone starting a new simpler version of that software.  AI coding is surely going to accelerate that process.  The only way to stop it is to resist adding new features.  This tool is unabashedly for my own workflows, and designed by me, so I'll add what I think is sensible and try to resist the rest.

That said, if there is something you think is sensible, then file an issue and I'll close it if I don't want that feature.  Bugs are also very welcome as issues.

## You're a researcher; is this software research-informed?

Afraid not -- not really.  My research is mainly in programming education, so tools for professionals are outside my expertise.  That said, the idea for the Engage button did arise in discussions with other researchers at [the seminar](https://www.dagstuhl.de/26492) and from [this article](https://thelastsoftwareengineer.substack.com/p/productive-friction-keep-learning) by researchers about ways to continue learning in the face of AI.  At the moment this is aimed at professionals, but juniors and seniors might find it useful.  I wouldn't recommend it for students.  My best guess at the moment as to how to learn to program is to first learn to code by writing it directly and then transition to using AI once you are comfortable with manual coding.  As Willingham suggests, ["Students should only use AI for things they already know how to do well."](https://dtwuva.substack.com/p/students-should-only-use-ai-for-things)  

## Configuration (optional, for power users)

| Variable | Default | Effect |
| --- | --- | --- |
| `TUSKA_PERMISSION_MODE` | `auto` | How agents decide whether they may run something: `auto` (a classifier approves routine actions), `acceptEdits` (stricter: only edits and a short list of read-only commands run unprompted, everything else goes to an approval card), `manual`, `plan` or `dontAsk`. `bypassPermissions` is deliberately not accepted. |
| `TUSKA_IGNORE_INSTALL_SCRIPTS` | unset | `1` adds `--ignore-scripts` to the dependency install. Your own npm configuration (for example `ignore-scripts=true`) is always respected. |
| `TUSKA_SANDBOX` | unset | `1` runs the agent's shell commands inside Claude Code's OS sandbox (Seatbelt on macOS, bubblewrap on Linux/WSL2): writes only inside the task's checkout and temp folder, no reading of `~/.ssh`, `~/.aws`, `~/.config/gh` and similar, network only to git hosts and package registries (add more with `TUSKA_SANDBOX_DOMAINS`, comma-separated). `git` and `gh` run outside it so pushes keep working. It does not cover Claude's file tools, MCP servers or hooks, or the installs and dev servers the app starts. If the sandbox cannot start the run fails rather than going unsandboxed. |
| `TUSKA_TRUST_PROJECT_CONFIG` | unset | By default agents read Claude Code settings from your own files only. A repository's own `.claude/settings.json` hooks and `.mcp.json` servers would otherwise run on your machine as soon as an agent starts in its checkout (`claude -p` shows no trust prompt). The repository's `CLAUDE.md` still applies. `1` lets agents use the repository's settings too; only do that if you trust every repository you add. |
| `TUSKA_ENV_PASSTHROUGH` | unset | Programs the app starts (agents, dependency installs, dev servers) get an allow-listed environment, not everything the app was launched with, so tokens in your shell (`NPM_TOKEN`, cloud keys, ...) are not readable by a repository's scripts. List extra variables a project needs here, comma-separated: exact names or prefixes ending in `*`, e.g. `NPM_TOKEN,MYCORP_*`. See `electron/env.ts` for what is passed by default. |
| `CLAUDE_BIN` | search `PATH` | Path to the `claude` executable. If unset and none is found, the copy inside the Claude desktop app is used (macOS and Windows). |
| `TUSKA_DATA` | `~/.tuska-dev` (inside a Tuska task, `~/.tuska-dev-tasks/<checkout>-<hash>`) | Data directory for the **browser dev backend** (`npm run dev`). |
| `TUSKA_SERVER_PORT` | `8787` (a free port inside a Tuska task) | Port of the dev backend. |
| `TUSKA_WEB_PORT` | `5173` (`TUSKA_PORT` inside a Tuska task) | Port of the Vite dev server. |
| `TUSKA_DEVTOOLS` | unset | `1` opens Chromium DevTools when Electron starts (F12 or Cmd/Ctrl+Shift+I toggles them anyway). |

## Where things are stored

| | Electron | `npm run dev` (browser) |
| --- | --- | --- |
| App state (projects, tasks, transcripts, session ids) | `state.json` in Electron's per-user data folder (`~/Library/Application Support/tuska/` on macOS) | `~/.tuska-dev/state.json` |
| Checkouts | `checkouts/<repo>/<task>/` in the same folder | `~/.tuska-dev/checkouts/…` |
| Shared history ("planets") | `checkouts/_planets/` | `~/.tuska-dev/checkouts/_planets/` |

The two are deliberately separate. A dev server started from inside a Tuska task (for example when working on Tuska in
Tuska) is separate again: it keeps everything in `~/.tuska-dev-tasks/<checkout>-<hash>/`, so it starts empty and cannot
overwrite the projects of the Tuska that started it. Those folders are not removed with the task; delete them when you
no longer want them. Global settings are held by the browser per port, so they are separate too.

Deleting a task's folder is always safe. **Do not delete `_planets` by hand while
tasks exist**: they borrow history from it. (If you do, the app rebuilds it before the next prompt.) See
[docs/architecture.md](docs/architecture.md#shared-history-planets-and-satellites).

## Security and privacy

This tool runs AI agents and project scripts **on your computer, with your permissions**. In particular:

- **Agents can run commands.** With the default `auto` permission mode, Claude's classifier decides whether routine
  commands run without asking you. In testing it let through commands like `gh issue view` and `pkill` unprompted, and
  this may change. Set `TUSKA_PERMISSION_MODE=acceptEdits` if you want to approve anything beyond edits yourself.
  `TUSKA_SANDBOX=1` additionally runs the agent's shell commands in an OS sandbox (see
  [Configuration](#configuration-optional-for-power-users)); `git` and `gh` stay outside it so pushes work.
- **New tasks install dependencies automatically**, which can run package install scripts, unless your npm
  configuration disables them (or you set `TUSKA_IGNORE_INSTALL_SCRIPTS=1`). Only add repositories you trust. Programs
  the app starts get an allow-listed environment, so tokens in your shell are not passed on unless you list them in
  `TUSKA_ENV_PASSTHROUGH`.
- **A repository's own Claude settings are ignored by default.** Its hooks and `.mcp.json` servers would otherwise run
  as soon as an agent starts (`TUSKA_TRUST_PROJECT_CONFIG=1` changes that).
- **Safeguards on the app's own file and git operations.** Deletes, writes and renames are refused outside the app's
  own folders, destructive git commands are refused unless a caller explicitly opts in, removing a checkout with
  unsaved work (uncommitted, unpushed or stashed) is refused unless forced, and a shared-history planet is not
  discarded while a checkout still borrows from it. Guarded actions and refusals are recorded in `audit.log` in the
  app's data folder. These guard what Tuska itself does, not commands an agent runs.
- **The browser dev backend has no login, but only matters if you are developing Tuska.** `npm run dev` starts a small
  HTTP backend so the interface can run in a browser. The packaged Electron app does not use it and is not affected.
  It binds to `127.0.0.1` only and rejects requests with an unexpected `Host` or `Origin` header or without the app's
  custom header, but it can clone repositories and run agents, so do not expose it to a network.
- **Network use.** Conversations go through your `claude` CLI, to Anthropic, as they would in a terminal. Project status
  calls GitHub (through `gh`, or anonymously). GitLab support exists in the code but is switched off.
- **AI search.** The project search's *AI* mode, used only when you press Enter or Ask, sends short excerpts of that project's
  conversations, Engage ones included (the task names and the start and end of each, never tool output), to a small tool-less
  run of the project's own coding agent: `claude` (model `haiku`, override with `TUSKA_SEARCH_MODEL`), or Codex, Copilot or Pi
  with their default model, so it needs no Claude installed. The excerpts go wherever that agent's conversations already go.
  The default *Text* mode never leaves your computer.
- **Anonymous usage statistics, on by default, easy to turn off.** Tuska counts a few things (how many tasks you create
  and archive, how often you use Contribute, Run and Engage, how long tasks last, how many sessions) and, at most once a
  day, sends the totals to the project's stats server. There is no user or installation id, so reports cannot be linked
  to each other or to you, and no names, paths, repository addresses, prompts or code are included; the server keeps
  your country (from the connection) but not your IP address. **Settings > Telemetry** lists exactly what is sent and has
  a button to opt out; counting then carries on locally but nothing is sent. The code is in
  [`src/model/telemetry.ts`](src/model/telemetry.ts), [`electron/telemetrySchema.ts`](electron/telemetrySchema.ts) and
  [`stats-worker/`](stats-worker/README.md).
- **Usage figures are estimates.** Claude reports 5-hour and 7-day usage for your whole account, in whole percent; the
  per-task figures are estimated from token cost.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Development

```sh
npm run dogfood          # run in the browser, with a button that git-pulls Tuska's own checkout and restarts it
npm test                 # unit tests (Vitest), about a second
npm run test:e2e         # browser tests (Playwright, using your installed Google Chrome)
npm run test:all         # both
npm run test:electron    # tests of the built Electron app (Playwright)
npm run build            # type-check and build the interface
npm run build:electron   # compile the Electron main process
npm run typecheck:server # type-check the dev backend
npm run package          # build an installer locally, into release/
```

The tests never call the real Claude: `tests/fixtures/fake-claude.mjs` is a stand-in `claude` that prints canned
output, and projects are cloned from local fixture repositories. The browser tests run their own copy of the app on
free ports chosen for each run, so they can run alongside `npm run dev`. The installer and package tests
(`tests/install`) are described in [tests/README.md](tests/README.md), along with the rest of the test setup; see also
[CONTRIBUTING.md](CONTRIBUTING.md).

### Project layout

```
src/            the Vue 3 interface
  components/     panes, task list, chat view, transcript items, dialogs
  model/          state, transcript parsing, usage, persistence (pure logic, heavily unit-tested)
  platform/       the one interface to the host: Electron IPC or the browser dev backend
electron/       main process and everything that touches git, processes and the network
  backends/       one adapter per coding agent (Claude, Codex, Copilot, Pi)
server/         the small HTTP + SSE backend that stands in for Electron in a browser
tests/          unit tests, Playwright tests, and the fake claude
docs/           architecture notes
scripts/        dev server wrapper, release and build helpers
site/           the download page published on GitHub Pages
stats-worker/   the server that receives the anonymous usage statistics
build/          packaging resources for the installers
.github/        CI, release and Pages workflows
```

## Known limitations

- Early prototype; expect rough edges and breaking changes to saved state.
- The installers on the [releases page](https://github.com/neilccbrown/tuska/releases) are unsigned and unnotarised, so expect OS warnings on first launch.
- The macOS installer is for Apple silicon only.
- Issues and CI status work for GitHub remotes only.
- One user, one machine: no accounts, no sync.
- Each task keeps its own `node_modules`, which can be large (about 600 MB for the project this was built around).

## License

[MIT](LICENSE) © 2026 Neil Brown and contributors.
