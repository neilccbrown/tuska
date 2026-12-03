# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately using GitHub's **"Report a vulnerability"** button on the repository's **Security** tab (private
vulnerability reporting). Include what you found, how to reproduce it, and what you think the impact is. You can expect
an acknowledgement within about a week. This is a small project maintained in spare time, so please be patient, and
allow time for a fix before disclosing publicly.

## What this software does, so you can judge impact

Tuska runs AI agents and project scripts **on the user's own computer, with the user's permissions**. That is the
product, not a bug, but it means the following are in scope and worth reporting:

- **The local backend** (`server/dev-server.ts`) clones repositories and runs agents, and has no login. It must only be
  reachable from the local machine by the app itself. Ways for another web page, another local user, or another host
  to reach it (bypassing the `Host`, `Origin` and custom-header checks, DNS rebinding, and so on) are vulnerabilities.
- **Path and argument handling**: any way to make the app run a command, or read or write a file, outside a task's own
  checkout; any way to turn a Git URL, task id, port or session id into extra command-line arguments.
- **The approval server** (`electron/approvals.ts`): any way for something other than the agent run it was created for to
  ask for, or grant, a permission.
- **The dev-server port guard** (`electron/port-guard.cjs`): it is loaded into every Node process an agent starts, so any
  way it could crash, change the behaviour of, or run code in an unrelated program is in scope.
- **The environment of started programs** (`electron/env.ts`): agents, dependency installs and dev servers get an
  allow-list, not the app's whole environment. Any way a variable outside the list (or the approval token) reaches a
  repository's scripts is in scope. `TUSKA_ENV_PASSTHROUGH` is the user's explicit way to add more.
- **Repository-supplied Claude Code configuration**: agents run with `--setting-sources user`, so a cloned repository's
  hooks, settings and `.mcp.json` servers do not run (`claude -p` has no trust dialog, so they otherwise would, as soon as
  an agent starts in the checkout). Any way for a repository's own configuration to run a command without the user
  choosing `TUSKA_TRUST_PROJECT_CONFIG=1` is in scope.
- **Leaking secrets**: tokens or credentials appearing in command lines, logs, saved state or commits.

## Known and accepted behaviour (not vulnerabilities)

- The agent's shell commands are not sandboxed unless `TUSKA_SANDBOX=1` is set. Even then Claude's file tools, MCP servers
  and hooks, `git`/`gh`, and the installs and dev servers the app starts itself run with the user's permissions.
- With the default `auto` permission mode, Claude's own classifier decides whether routine commands run without asking.
  Use `TUSKA_PERMISSION_MODE=acceptEdits` for stricter behaviour.
- New tasks run the project's dependency install, which can run package install scripts, unless the user's npm
  configuration disables them. Only add repositories you trust.
- A repository you add can contain anything; the app does not sandbox it.
- The agent itself is signed in (`ANTHROPIC_*`, `AWS_*`, `GH_*`/`GITHUB_TOKEN` and similar are passed to it), so a
  command it runs can use those credentials. (Claude Code's `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` would hide them, but it also
  forces Claude out of `auto` permission mode, so the app does not use it and removes it if it was inherited.) Dependency
  installs and dev servers do not get these credentials.
- The approval token is written to a private (0600) config file that Claude reads at startup and that is deleted when it
  first connects, so it is not in the environment or on the command line. A program running as the same user could still
  read it in that brief window, or read the agent's memory with debugger privileges; that is the same level of access as
  the user's own files.

## Supported versions

Only the latest commit on the default branch is supported. There are no releases yet.
