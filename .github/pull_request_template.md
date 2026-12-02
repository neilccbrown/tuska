## What and why

<!-- What does this change, and why? Link the issue it fixes, if there is one. -->

## Checklist

- [ ] `npm run build`, `npm run build:electron` and `npm run typecheck:server` pass
- [ ] `npm test` and `npm run test:e2e` pass
- [ ] New behaviour has a test; a bug fix has a test that fails without the fix
- [ ] The interface (`src/`) still only reaches the machine through `src/platform/`
- [ ] No absolute paths, secrets or machine-specific assumptions added
- [ ] Docs (README, `docs/architecture.md`) updated if behaviour or setup changed
