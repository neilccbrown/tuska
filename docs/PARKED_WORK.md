# Parked work: GitLab support

GitLab support (open-issue counts, CI status, issue browser) is **built but switched off**. The GitHub code was
generalised underneath it and that part is live. This file is what you need to pick the work up again.

## State

- Switch: `features.gitlab` in [`electron/detect.ts`](../electron/detect.ts), now `true` unless `TUSKA_GITLAB=0`. While it is false nothing is
  recognised as GitLab (not even gitlab.com) and no host is probed, so users see nothing.
- Tested only against **mocked** API responses (`tests/unit/gitlab.test.ts`, plus mocked-backend e2e cases in
  `tests/e2e/projects.spec.ts` and `issues.spec.ts`). It has **never run against a real GitLab or a real `glab`**.

## Why it was parked

We could not verify it against a private instance. The test host (`gitlab.bluej.org`) needs a login, and `glab auth
login` with "Web" needs an admin to register an OAuth application on the instance. Early `glab api` calls returned
`404 Project Not Found`, which GitLab also uses for "you cannot see this project", so it was never established whether
that was a wrong path or missing access.

## Signing in without `glab` or a token (built, untried against a real GitLab)

Tuska now signs in to GitLab itself, so neither `glab` nor a hand-made token is needed: [`electron/gitlabAuth.ts`](../electron/gitlabAuth.ts)
does OAuth for desktop apps (authorization code + PKCE, `read_api` only, no client secret) in the user's browser, with a
short-lived listener on `http://127.0.0.1:7745/gitlab/callback` to catch the redirect. The UI is `GitLabSignIn.vue`,
offered from the project status line and from the ticket and CI lists when a GitLab could not be read anonymously.
Request order in `gitlab.ts`: Tuska's own sign-in, then `glab`, then anonymous. Tokens are refreshed (GitLab rotates the
refresh token each time) and kept per host in `gitlab-auth.json`, sealed with Electron's `safeStorage` in the desktop app
and plain (0600) in the dev backend.

GitLab will not do OAuth without an application registered on the instance (no dynamic registration for this: it is
limited to the `mcp` scope). Two ways round that:

- **Per instance, no admin:** any user can register one under *Preferences → Applications* (redirect URI
  `http://127.0.0.1:7745/gitlab/callback`, **Confidential unticked**, scope `read_api`). The dialog walks the user
  through it and remembers the Application ID; it is not a secret and other users of that instance can reuse it.
  A user-owned application is, as far as the docs say, usable by other users, **but that is unverified** (see below).
- **Built in for gitlab.com:** register one application on gitlab.com and put its ID in `BUILT_IN_CLIENT_IDS`
  in `gitlabAuth.ts`. Then gitlab.com needs no setup at all. Not done: it needs an account to register it under.

The device grant (needs GitLab 17.9+, no redirect URI, no port) would avoid the fixed port and could replace the
loopback listener; it was not chosen because it shows the user a code to type, and 17.9 excludes older self-hosted
instances. Note too that the docs' fine-grained applications (GitLab 19.6, flag `granular_oauth_tokens`) issue tokens with
only the `granular` scope and so cannot give `read_api`; use a legacy application.

Things to check against a real instance (gitlab.bluej.org is the test one):

1. Does `/oauth/authorize` accept the `http://127.0.0.1:7745/...` redirect for a user-owned, non-confidential application,
   and can a second user of the instance authorize it? (Not stated in GitLab's docs.)
2. Does the token request really need no `client_secret` for a non-confidential application, and does refresh work the same way?
3. Is `/api/v4/user` readable with `read_api` (it is used only to show the username; a failure is ignored)?
4. GitLab support is on by default (`TUSKA_GITLAB=0` switches it off); set `TUSKA_GITLAB_CALLBACK_PORT` if 7745 is taken
   (the redirect URI registered must then match).

## The agent reading GitLab (built, untried against a real GitLab)

Claude reads GitLab through Tuska's sign-in without holding the token: `electron/agentGitLab.ts` adds a `gitlab_get` tool to the
app's local MCP server (`approvals.ts`), offered only when the task's `origin` or `upstream` remote is not on GitHub and only to
runs that have the broker (not the read-only Engage sessions, and Claude only: the other harnesses do not use that server).
It is GET only, limited to the task's own project and to issues, merge requests, pipelines, jobs, commits and the repository
(never variables, tokens, hooks or runners), returns text only (the end of a long log), is allowed without a prompt, and the system prompt
tells the agent it exists. The token is added in the app (`glGetRaw` in `gitlab.ts`) and never enters the agent's environment.
Tests: `tests/unit/agent-gitlab.test.ts`. To check for real: ask Claude about a failing job's log on a private project.

## Where this branch stands, and what is next

Branch `gitlab-oauth`: GitLab support is **on by default** here (`TUSKA_GITLAB=0` turns it off) and the in-app OAuth
sign-in is built. Unit tests for it pass (`tests/unit/gitlab-auth.test.ts`, `gitlab.test.ts`, `detect.test.ts`, `i18n.test.ts`)
and the new `tests/e2e/gitlab-sign-in.spec.ts` (mocked backend) passed. Nothing has run against a real GitLab.

Next, in order:

1. **Try it for real** against a private instance: start Tuska, add a project on it, press "Sign in to GitLab", register the
   application as the dialog says, and work through the "Things to check" list above. Fix whatever differs (the redirect
   URI rules and the no-client-secret refresh are the likeliest surprises). If a user-owned application cannot be shared
   between users, say so in the dialog text, or fall back to the device grant (needs GitLab 17.9+).
2. **Register a gitlab.com application** and put its ID in `BUILT_IN_CLIENT_IDS` (`electron/gitlabAuth.ts`), so gitlab.com
   needs no setup.
3. **Restore what was reverted while parked** (list in "To resume", step 4): `glab` in `electron/env.ts` and the sandbox
   settings in `electron/backends/claude.ts` (the sandbox code now lives there, not `agent.ts`), the README text (network use,
   including the one-off `/api/v4/version` request to any unknown host, and that GitLab is supported), the GitLab URL in
   `ProjectDialog.vue`'s origin help, and `tests/unit/env.test.ts`. Also add `gitlab-auth.json`'s folder to the sandbox's
   read-deny list if the sandbox is on (it holds tokens; the desktop app seals them, the dev backend does not).
4. **Sign-out and account management UI**: the backend has `gitlabSignOut` and `gitlabAccounts`, but nothing in Settings
   uses them yet. A "GitLab accounts" section (host, user, Sign out, change Application ID) is the obvious home.
5. **Unverified e2e state**: a run of `issues.spec.ts` and `ci-runs.spec.ts` on this Windows machine had 22 failures, all
   timing out in `beforeEach` at the real clone step, before any GitLab code. Not confirmed whether they also fail on a clean
   `main` here (an attempt to check was interrupted); re-run them on another machine or CI. `npm run build` and the
   Electron build were not run either.
6. Six unit tests (`files`, `pi-backend`, `planet`, `port-guard`, `safeRm`, `setup`) fail on this Windows machine
   (symlink permissions, CRLF) with or without these changes.

## How the code is laid out

| File | Role |
|---|---|
| `electron/detect.ts` | `parseRemote` (https / ssh:// / scp-style, nested groups), `detectForge`, the `features` switch. github.com and gitlab.com by name; any other host is probed with `GET /api/v4/version` (200 with `version`+`revision`, or exactly `401 {"message":"401 Unauthorized"}`), no redirects. Answers are cached per host: yes forever, no 10 min, unreachable 30 s. |
| `electron/forge.ts` | `Forge` interface and the dispatcher used by `main.ts` and `server/dev-server.ts` (`getRepoStats`, `getCommitCi`, `getCommitsCi`, `getDefaultBranchCi`). Handles issues and CI being on different hosts. Adds `forge`, `ciLink`, and `unsupported` to the stats. |
| `electron/github.ts` | The original GitHub code, unchanged apart from two optional `RepoStats` fields. |
| `electron/gitlab.ts` | GitLab via `glab api --hostname <host> '<path>?<query>'`, falling back to the anonymous API. Pipelines are mapped to GitHub's run shape (`pipelineAsRun`) so `classifyRuns` / `classifyCommitRuns` are shared. |
| `electron/issues.ts` | `githubTracker` and `gitlabTracker`. `IssueTracker.supports()` may be async. `IssueList.signIn` carries the sign-in hint. |
| `src/model/git.ts` | `isRemoteUrl` replaced the GitHub-only `parseGitHubUrl`; the backend decides whether a host is queryable. |

API mapping used for GitLab: issue count `projects/:path/issues_statistics`; queued = pipelines `status=pending`, running =
`status=running`; a commit's CI = pipelines `?sha=<full sha>` (abbreviations are expanded first); superseded pipelines use
the branch's pipelines plus `repository/branches/:b`; containment = `repository/merge_base`; issues =
`projects/:path/issues` with `issue_type=issue`, `state=opened|closed|all`, `with_labels_details=true`. Project paths are
URL-encoded as one segment (`group%2Fsub%2Fproject`).

## To resume

1. Run Tuska and sign in from the app (above). `glab` is still used if the user has it and has not
   signed in from the app; for that, sign in with a **personal access token** with `read_api` scope (avatar →
   Preferences → Access tokens): `glab auth login --hostname <host>` and choose Token. Or export `GITLAB_TOKEN` and `GITLAB_HOST`.
2. Check the project is visible and find its exact path:
   `glab api --hostname <host> 'projects?membership=true&search=<name>'` and read `path_with_namespace`.
3. Verify the assumptions the code relies on, and fix whatever differs:
   - `glab api --hostname <host> 'projects/<group>%2F<proj>/issues_statistics'` returns `statistics.counts.opened`.
   - A query string inside the endpoint argument (`...pipelines?status=running&per_page=100`) works as written.
   - `glab api` exits non-zero on a 404 and puts the HTTP status in its message (the code matches `/404|not found/i`).
   - `refs[]=a&refs[]=b` on `merge_base` is accepted.
   - Anonymous `GET /api/v4/version` on the real instance returns the 401 body the probe expects.
4. Restore what was reverted when parking (all were reverted on purpose, to keep the parked state inert):
   - `electron/env.ts`: allow `GITLAB_TOKEN` and `GITLAB_HOST` for the agent profile, and add `GLAB_` to `AGENT_PREFIX`
     (and update the profile description comment).
   - `electron/agent.ts`: add `glab *` to the sandbox `excludedCommands` and `~/.config/glab-cli` to `SANDBOX_DENY_READ`.
   - `tests/unit/env.test.ts`: cover those (`GITLAB_TOKEN`, `GLAB_CONFIG_DIR`; the sandbox test expects `glab *`).
   - `README.md`: "Only GitHub and GitLab (gitlab.com or self-hosted)", the network-use note including the one-off probe to
     `https://<host>/api/v4/version`, the limitations below, and `glab` next to `gh` in the `TUSKA_SANDBOX` row.
   - `src/components/ProjectDialog.vue`: mention a GitLab URL in the origin help text.
   - `docs/architecture.md`: drop the "switched off" wording.
5. GitLab is now on by default (`features.gitlab` in `detect.ts`), so just run the unit tests and the `projects`, `issues` and `status-polling` e2e specs.

## Known limits and open ideas

- A GitLab served under a path prefix (`https://host/gitlab/...`) is not supported: the project path would include the prefix.
- Anonymous access works only for public projects. The status line, ticket list and CI list now offer "Sign in to GitLab"
  when that is what is missing.
- Instances with an internal or self-signed CA: `glab` copes, but the fallback `fetch` does not (`NODE_EXTRA_CA_CERTS`
  would need passing through).
- Issue paging: `hasMore` is guessed from a full page, because `glab` does not expose the total-count header.
- The sandbox (`TUSKA_SANDBOX`) allows only gitlab.com by default; a self-hosted host needs `TUSKA_SANDBOX_DOMAINS`.
- `getCommitsCi` for GitLab does one lookup per commit (GitHub does one listing for all); fine for a few commits.
- Host detection is not persisted across restarts.
- Other providers (Gitea/Forgejo, Bitbucket, GitHub Enterprise) would slot in as another `Forge` plus `IssueTracker`.
