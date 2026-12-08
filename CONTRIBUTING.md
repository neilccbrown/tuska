# Contributing

Thanks for your interest. This is an early-stage project, so the most useful contributions right now are bug reports,
small focused fixes, and tests.

## Setting up

You need Node.js 24 or newer, git, and (to use the app for real) the Claude Code CLI. See the
[README](README.md#requirements).

```sh
git clone <your fork>
cd tuska
npm ci
npm run dev        # the app in a browser, with its local backend
```

## Before you open a pull request

Run the whole check locally; CI runs the same things.

```sh
npm run build              # type-check and build the interface
npm run build:electron     # compile the Electron main process
npm run build:site         # build the website (README.md plus a download button) into dist-site/
npm run typecheck:server   # type-check the dev backend
npm test                   # unit tests (fast)
npm run test:e2e           # browser tests (needs Google Chrome, or see below)
npm run test:electron      # opens the real Electron app (after build + build:electron); set TUSKA_ELECTRON_EXE to test a packaged or installed build
```

The browser tests use your installed Google Chrome by default. To use Playwright's own Chromium instead:

```sh
npx playwright install chromium
PW_CHANNEL= npm run test:e2e
```

**The tests never call the real Claude.** They use `tests/fixtures/fake-claude.mjs`, a stand-in that prints canned
output, and local fixture repositories, so they are free, fast and deterministic. Please keep it that way. If you add
behaviour the fake needs to imitate, extend the fake (its header lists the magic words a prompt can use).

## What makes a good change

- **Small and focused**, with a clear description of what changed and why.
- **Tested, including an end-to-end test by default.** Every new user-visible feature gets a Playwright test in
  `tests/e2e/` (in the same commit), in addition to any unit tests; only skip it when a browser test genuinely cannot
  cover the behaviour, and say so in the commit message. New behaviour comes with a test, and a bug fix comes with a test that fails without the fix. If you can,
  check that your test really fails when the fix is removed.
- **Keep the seams.** The interface (`src/`) must not import Electron or Node; everything that touches the machine goes
  through `src/platform/`. Pure logic belongs in `src/model/`, where it is cheap to test.
- **Nothing hard-coded to one machine**: no absolute paths, no assumptions about `localhost` resolving to IPv4 or IPv6.
- **Mind Windows and macOS** even though they are not both tested yet: use `path` for paths, avoid shell-specific syntax,
  and keep line endings as LF (see `.gitattributes`).
- **Security-sensitive code** (anything that runs commands, builds command lines, or accepts paths from the renderer)
  needs extra care: validate inputs, and add tests for the hostile cases.

## Commit messages

Write a short summary line in the imperative ("Add …", "Fix …"), then a paragraph on what and why. Explain behaviour,
not just files changed.

## Reporting bugs and ideas

Use the issue templates. For anything security-related, **do not open a public issue**; see [SECURITY.md](SECURITY.md).

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).

## Translations

User-visible text lives in `src/i18n/`. `en.ts` is the source of truth; other languages (for example `fr.ts`) may be
partial and fall back to English. In components use `t('some.key', { name })` instead of a literal string; to add a
language, create `src/i18n/<code>.ts` and list it in `LOCALES` in `src/i18n/index.ts`. Only the Settings dialog is
converted so far; prompts sent to the agent stay in English.
