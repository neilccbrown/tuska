# Configuration

Optional environment variables, for power users. Set them in the environment Tuska is launched from.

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
| `TUSKA_REMOTE`, `TUSKA_HOST`, `TUSKA_PASSWORD`, `TUSKA_PASSWORD_FILE` | unset | Let browsers on other machines use this Tuska (the dev server, dogfood, or the Electron app), behind a password that is required to start. `TUSKA_HOST=all` listens on every interface. See [LAN_RUNNING.md](LAN_RUNNING.md). |
| `TUSKA_GITLAB` | on | `0` switches off the (experimental, not yet tried against a real GitLab) GitLab support: status, issues and CI for gitlab.com and self-hosted GitLabs, with an in-app OAuth sign-in. |
| `TUSKA_GITLAB_CALLBACK_PORT` | `7745` | The local port GitLab sends your browser back to when you sign in. It is part of the redirect URI registered with the GitLab application (`http://127.0.0.1:<port>/gitlab/callback`), so change it only together with that. |
| `TUSKA_DEVTOOLS` | unset | `1` opens Chromium DevTools when Electron starts (F12 or Cmd/Ctrl+Shift+I toggles them anyway). |
