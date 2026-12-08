# Design decisions

Why things are the way they are. [`architecture.md`](architecture.md) says *what* the pieces are; this file
records the reasoning, including the options that were rejected, so nobody has to rediscover it. Add new decisions at
the end, and when one is reversed, say so here rather than deleting it.

## 1. How tasks get their Git checkouts

### The requirement

Each task is a Claude Code session working in its own checkout of the project, so several agents can edit, build and
commit at once without disturbing each other. That means each task needs its own working tree, its own branch, its own
index and stash, and its own remote-tracking state. Several things pull in different directions:

- **Disk and time.** A full clone of the first real test project (Strype) was about **572 MB**, nearly all of it
  history, and every task would repeat it.
- **History.** Agents are more useful with real history (`git log`, `git blame`, bisecting), so a task should not be
  limited to a shallow clone.
- **Independence.** "Does this task have unsaved work?" (the check before archiving) must be answerable per task, from
  that task's checkout alone, with no other task able to change the answer.
- **Windows.** The app is meant to run on Windows too, so it cannot rely on filesystem features that are awkward there.
- **Survival and cleanup.** Checkouts must survive a reboot and be easy for the user to delete by hand.

### The options considered

Terms: the **planet** is the one full-history copy kept per project; a **satellite** is a task's checkout.

| Option | Full history lives… | Cost per task | Verdict |
| --- | --- | --- | --- |
| **A. Full clone per task** | in every task | ~570 MB, a full download each time | Simple and robust, but the cost grows with every task. Rejected as the default. |
| **B. `git worktree`** from one clone | once, in the base clone | Small | Rejected: worktrees *share* one repository, so branches, tags, the stash, config and remote-tracking refs are shared (only `HEAD` and the index are per-worktree). The stash in particular cannot be attributed to a task, so "unsaved work" cannot be judged per task, and an agent running `git branch -D`, `git stash clear`, `git remote set-url` or `git fetch --prune` would affect every other task. The base repository would also be the one agents commit into, so their `gc`, `reflog expire` or `prune` would act on it, and the planet's append-only guarantee (below) would have to hold against arbitrary agent commands. Losing the base loses branch tips and the worktree links, which objects cannot restore; a lost planet is fully recoverable. A worktree cannot easily be made standalone (compare `detachFromPlanet`), and its `.git` is a file pointing back to the base, which some tools handle badly. |
| **C. Shallow clone per task** (`--depth`) | nowhere locally | Small | Rejected as the default: agents lose `git log`/`blame` depth, and fetching more history later is a per-task cost. |
| **D. Local clone with hard links** | in the planet; objects hard-linked | Small | Rejected: it depends on hard links, which are unreliable on Windows and cannot cross drives. |
| **E. Planet and satellites sharing objects through git *alternates*** (`git clone --shared`) | **once, in the planet** | Only the working tree (~90 MB for Strype), created in about 0.3 to 0.5 s | **Chosen.** |

The deciding points:

1. **Full history exists in one place, and the satellites don't copy it.** A satellite's `.git/objects/info/alternates`
   is a plain text file naming the planet's object store, so reads fall through to it. Nothing is hard-linked.
2. **Each satellite is still a complete, independent repository.** Its own branches, stash, index, config and
   remote-tracking refs. Archiving checks, `git status`, pushes and everything else work exactly as they would in an
   ordinary clone. That is the property worktrees could not give.
   Worktrees *would* be cheaper, and some of their drawbacks are minor on their own: "one branch per worktree" is
   harmless if each task has its own branch, and "ahead of upstream" can be judged per branch. They would be workable if
   tasks were fully trusted, used uniquely named branches and never stashed. Agents run arbitrary git commands and each
   task's state must be judged independently, so shared refs and a shared stash are a real problem, not a theoretical
   one. Alternates give the same object sharing without sharing any mutable state.
3. **Plain paths only.** Alternates are a text file with a path in it, so this works on Windows and across drives, with
   no symlink or hard-link privileges.
4. **Pushes, pulls and fetches never touch the planet.** A satellite's `origin` is re-pointed at the *real* remote (the
   clone sets it to the planet's path first, then it is corrected and fetched), so what the user and the agent see is
   normal Git against the real remote. The planet is just a cache of objects.
5. **The planet is an implementation detail.** It lives in `checkouts/_planets/`, is never offered to the user, and
   `validateCheckout` refuses it as a working directory for an agent or for repository inspection.

### The cost of choosing alternates, and the safeguards

Alternates have one serious failure mode: if the planet loses an object that a satellite still needs, the satellite is
corrupt. The planet therefore has to be treated as append-only.

- **Never prune.** `gc.auto=0`, `gc.pruneExpire=never`, `gc.reflogExpire=never`, `gc.reflogExpireUnreachable=never`,
  `maintenance.auto=false`, `receive.autogc=false`, and `core.logAllRefUpdates=always` so reflogs keep otherwise
  unreachable history alive.
- **Fetch without `--prune`.** Deleting a ref deletes its reflog, which is what keeps rewritten (force-pushed) history
  reachable. The *satellites* fetch with `--prune`; the planet does not.
- **Tested rather than assumed.** The tests run `git gc`, `gc --prune=now` and `git prune` against a planet after an
  upstream force-push and check that satellites still work.
- **Heal instead of fail.** The planet is rebuilt before each prompt if it has been deleted (objects are
  content-addressed, so rebuilding it repairs every satellite at once). A damaged planet is moved aside as
  `.corrupt-<timestamp>`, not deleted. `detachFromPlanet` copies the borrowed objects in and removes the alternates
  file, making a satellite self-contained, for example before moving or sharing one.
- **Serialised.** Planet updates take a per-planet lock, so two tasks created at once cannot race.
- **Follows the remote's default branch.** The planet tracks the remote's HEAD, so a project whose default branch is
  renamed keeps working.

### Measured result

For Strype: the full history is stored once (572 MB). Each satellite is about 90 MB, almost entirely the working tree,
and takes roughly 0.3 to 0.5 s to create after the planet exists. The first task in a project pays for the planet
clone; later tasks do not.

### What would make us revisit this

- If a project's tasks routinely need to be moved or deleted independently of one another and the planet becomes a
  liability, offer "detach on creation" (`detachFromPlanet`) as a setting.
- If Git changes how alternates or `--shared` clones behave, or a hosting feature such as partial clone with
  `--filter=blob:none` becomes dependable across the hosts users actually use, a partial clone per task could replace
  the planet. It was not chosen because it needs server support and fetches objects lazily, which makes agents slow and
  offline use fragile.
- Windows has not been tested yet. The design avoids the known problems, but that is a claim, not a result.

## 2. Where checkouts live

Under the app's data folder in `checkouts/<repo>/<task id>/` (and `checkouts/_planets/` for planets): somewhere that
survives a reboot (unlike a temporary directory), is in one known place, and can be deleted by hand without touching the
user's own projects. Checkouts are created when the task is created, not when the first prompt is sent, so the clone
progress is visible and the agent never starts in a half-made directory. Archiving a task keeps its checkout and its
dev-server port, so it can be restored.

## 3. Dependencies are installed with the lockfile, and cannot dirty the checkout

After cloning, the app runs a *frozen* install (`npm ci` and equivalents) so the lockfile is never rewritten, then
restores any tracked file the install modified and hides new untracked files through the checkout's own
`.git/info/exclude`. The reason is that a task's "unsaved work" check, and the agent's own commits, must reflect only
what the agent did, never what the installer did. It respects the user's own npm configuration, because overriding it
(for example `ignore-scripts`) would be surprising and sometimes unsafe.

## 4. Dev-server ports are allocated and enforced without editing source

Every web-app task gets its own port, unique across all projects and tasks, so several tasks can run their dev servers
at once. Environment variables are not enough (projects hard-code `--port 8081` in scripts), and editing
`package.json` would put an unwanted change in front of a commit. So a small preload (`port-guard.cjs`) rewrites the
port of known dev servers in the agent's own Node processes, and does nothing otherwise. Availability is checked by
binding each loopback address separately, because on macOS binding the wildcard address succeeds even when
`127.0.0.1` is already taken.

The dev server itself is started by the app, not left to the agent, so it is up before anyone asks. Because "the right
command" differs per project (Strype has `serve:python`, `serve:microbit`, ...) the app asks once, suggests the
project's own scripts, and remembers the answer on the project; editing the project changes it.

## 5. The transcript has no hidden items

Items the interface used to hide (the "session started" line, `ToolSearch` calls) are now shown folded like every
other low-value item. A separate "show N hidden" switch was a second, easily overlooked way of seeing the same
information. There are now two display modes, *shown* and *collapsed*, and everything is reachable by clicking.

## 6. The commit graph is our own code

The History view draws its lines and dots with a small lane layout (`src/model/gitGraph.ts`) and one SVG per row,
rather than a library. When this was decided (December 2026) there was no maintained Vue component; the React ones
would have meant shipping React as well; GitKraken's renderer is under a paid licence; and the one suitable web
component (`@web-git-graph/web`) was very new, had one author and could not be translated. The first version is
deliberately small: the latest 200 commits, no paging, search or virtual scrolling. If those are wanted, look at the
libraries again before building them.
