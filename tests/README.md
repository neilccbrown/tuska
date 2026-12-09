# Tests

```
npm test            # unit tests (Vitest), ~1s
npm run test:e2e    # browser tests (Playwright), ~30s
npm run test:all    # both
npx playwright show-report    # HTML report after an e2e run (traces and screenshots for failures)
```

## Unit tests (`tests/unit`)
Plain Node, no browser. They cover the transcript parser, cost accounting, persistence/migration, git URL
helpers, the Electron-side backend (cloning real throwaway git repos, repo state, path validation, the state
file) and the store's archive and project-status flows with a stubbed platform.

## End-to-end tests (`tests/e2e`)
`playwright.config.ts` starts its own copy of the app on two free ports picked fresh each run (so it can run next to your own
`npm run dev`, or another clone's tests) with an isolated data directory in `tests/.tmp`. Nothing touches `~/.tuska-dev`.

* **No real Claude.** `CLAUDE_BIN` points at `tests/fixtures/fake-claude.mjs`, which prints a canned
  `stream-json` conversation (two tool calls, a reply with a `## Verification` section, per-prompt and
  cumulative cost). Magic words in a prompt change its behaviour: `dirty` leaves an uncommitted file in the
  checkout, `slow` takes ~1.5s, `fail` ends with an error.
* **No network.** Projects clone a local fixture repo via `file://`. The GitHub status line is tested by
  intercepting `/api/repo-stats` in the browser.
* **Browser.** Uses your installed Google Chrome (`channel: 'chrome'`). To use Playwright's own Chromium
  instead (e.g. on CI): `npx playwright install chromium` then `PW_CHANNEL= npm run test:e2e`.
* Tests share one backend, so they run serially (`workers: 1`); each starts from a wiped state file.

## Electron tests (`tests/electron`)
`npm run test:electron` (after `npm run build` and `npm run build:electron`) drives the real app: the preload bridge, the
IPC handlers and the processes the main process starts, which the browser tests replace with the dev server. It covers
what differs between systems and in a packaged build: npm and agent `.cmd` launchers, the port guard, stopping process
trees, quitting, paths with spaces, deleting checkouts, and agents that are missing, signed out or refused. Each test has its
own user-data folder and a fake Claude.

`TUSKA_ELECTRON_HIDDEN=1 npm run test:electron` keeps the windows off the screen and the Dock (source builds only), so the suite can run while you work; it loads `tests/electron/hidden-windows.cjs` into the app.

`npm run test:electron:repeat` runs every Electron test three times, to find ones that only sometimes pass (run it now and then, and after changing timing-sensitive code).

The failure specs (`agent-failures`, `tool-failures`, `forge-failures`, `resilience`) cover an agent that is killed, exits silently, babbles, floods or hangs (each a magic word in the fake Claude), run commands and dev servers that fail, odd state files, services that hang, a `gh` and a `git` that fail, hang or print rubbish (stand-ins first on the PATH, and the app's `fetch` replaced so nothing reaches GitHub), what the page may ask the browser for, the locked-down renderer, and axe in the Electron window. `tests/unit/fuzz.test.ts` feeds seeded random input to the parsers that face untrusted text (`FUZZ_SEED` and `FUZZ_ROUNDS` replay or extend a run), `tests/unit/stopping.test.ts` covers stopping programs and the watchdog that stops them if the app is killed, and `tests/unit/packaging.test.ts` checks that the files a packaged app runs with plain `node` are copied and unpacked.

`TUSKA_ELECTRON_EXE` points the same tests at a packaged or installed app, and `TUSKA_ELECTRON_SANDBOX=1` leaves
Chromium's sandbox on. The Electron workflow (run by hand, or by a release tag) runs them from source and packaged on
Linux (x64 and ARM), macOS and Windows, and against the installed `.deb`, the AppImage and the app as installed by the
Windows installer, each as a job of its own so they run side by side once the packages are built.

`tests/install` (`playwright.install.config.ts`) tests the packages themselves on Linux and Windows: installs an earlier
published package, uses it, upgrades it to the new build, checks the version, shortcuts and that projects and
conversations carried over, then uninstalls. It does this from the latest release, from the latest release candidate, and
with the old app left open (the Windows installer closes it; apt leaves it running), and with an agent at work in it. It changes the machine and uses the
real data folder, so it only runs on CI.

## Setup and dev-server port tests
`tests/unit/setup.test.ts` runs **real `npm`** against small fixture repositories whose dependencies are local `file:`
packages, so installs work offline. The e2e fixtures (`webapp`, `webapp-two`, `broken-install`, built by
`playwright.config.ts`) use a local package named `vite` so they count as web apps. Note that this machine's
`~/.npmrc` sets `ignore-scripts=true`; tests that need install scripts to run set `npm_config_ignore_scripts=false`
explicitly. `tests/unit/port-guard.test.ts` launches real Node processes with the guard loaded through `NODE_OPTIONS`.
The fake claude reports the dev-server environment it was started with when a prompt contains "which port".

