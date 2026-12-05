# Parked work: GitLab support

GitLab support (open-issue counts, CI status, issue browser) is **built but switched off**. The GitHub code was
generalised underneath it and that part is live. This file is what you need to pick the work up again.

## State

- Switch: `features.gitlab` in [`electron/detect.ts`](../electron/detect.ts), currently `false`. While it is false nothing is
  recognised as GitLab (not even gitlab.com) and no host is probed, so users see nothing.
- Tested only against **mocked** API responses (`tests/unit/gitlab.test.ts`, plus mocked-backend e2e cases in
  `tests/e2e/projects.spec.ts` and `issues.spec.ts`). It has **never run against a real GitLab or a real `glab`**.

## Why it was parked

We could not verify it against a private instance. The test host (`gitlab.bluej.org`) needs a login, and `glab auth
login` with "Web" needs an admin to register an OAuth application on the instance. The alternative is a personal access
token (below), which was not yet tried. Early `glab api` calls returned `404 Project Not Found`, which GitLab also uses
for "you cannot see this project", so it was never established whether that was a wrong path or missing access.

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

1. Install `glab` (macOS: `brew install glab`). Sign in with a **personal access token** with `read_api` scope (avatar →
   Preferences → Access tokens), not the Web option: `glab auth login --hostname <host>` and choose Token. Or export
   `GITLAB_TOKEN` and `GITLAB_HOST`.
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
5. Set `features.gitlab = true`, and run the unit tests and the `projects`, `issues` and `status-polling` e2e specs.

## Known limits and open ideas

- A GitLab served under a path prefix (`https://host/gitlab/...`) is not supported: the project path would include the prefix.
- Anonymous access works only for public projects. Clearer UI for "this instance needs a login" (a visible "Sign in to
  GitLab" with the command, instead of only a tooltip) was proposed but not built.
- Users without `glab`: the anonymous fallback ignores `GITLAB_TOKEN`. Sending it as a `PRIVATE-TOKEN` header (only to the
  detected host, never persisted) would remove the need for `glab`. Not built.
- Instances with an internal or self-signed CA: `glab` copes, but the fallback `fetch` does not (`NODE_EXTRA_CA_CERTS`
  would need passing through).
- Issue paging: `hasMore` is guessed from a full page, because `glab` does not expose the total-count header.
- The sandbox (`TUSKA_SANDBOX`) allows only gitlab.com by default; a self-hosted host needs `TUSKA_SANDBOX_DOMAINS`.
- `getCommitsCi` for GitLab does one lookup per commit (GitHub does one listing for all); fine for a few commits.
- Host detection is not persisted across restarts.
- Other providers (Gitea/Forgejo, Bitbucket, GitHub Enterprise) would slot in as another `Forge` plus `IssueTracker`.
