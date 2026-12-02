# Notes for coding agents

- **Always add end-to-end tests for new features by default.** Any new user-visible behaviour gets a Playwright test in
  `tests/e2e/` in the same change (extend `tests/fixtures/fake-claude.mjs` if it needs new canned behaviour), plus unit
  tests where useful. Bug fixes get a regression test. If a feature truly can't be covered end to end, say why in the
  commit message.
- Run `npm run build`, `npm test` and `npm run test:e2e` before finishing. See [CONTRIBUTING.md](CONTRIBUTING.md).
