# Notes for coding agents

- **Always add end-to-end tests for new features by default.** Any new user-visible behaviour gets a Playwright test in
  `tests/e2e/` in the same change (extend `tests/fixtures/fake-claude.mjs` if it needs new canned behaviour), plus unit
  tests where useful. Bug fixes get a regression test. If a feature truly can't be covered end to end, say why in the
  commit message.
- **Test all new or changed behaviour, edge cases included, unless the change is trivial.** Cover the awkward inputs
  and states too (empty, repeated, already-set, failure paths), not just the happy path. Only skip tests for changes
  with no behaviour worth asserting (typos, copy tweaks, pure renames).
- **Releases are made by tagging, never by editing `package.json`'s version.** Versions are `YYYY.MMDD.N` (MMDD
  unpadded, N counts releases that day). When asked to "make a release candidate", make sure the work is committed and
  pushed to `main`, then run `node scripts/release.mjs rc` (add `--dry-run` to preview). When asked to "make a release",
  do the same but run `node scripts/release.mjs release`; don't make a candidate first. When asked to "release this
  candidate" (or "release rc X"), run `node scripts/release.mjs promote [rc-tag]`; it tags the candidate's own commit.
  All three refuse to tag a commit CI has not passed on, so wait for CI after pushing; don't work around the refusal.
  `node scripts/release.mjs status` shows the latest release and open candidate. Pushing the tag makes
  `.github/workflows/electron.yml` build all platforms and publish a GitHub release (candidates are pre-releases).
  Don't hand-build tags; the script computes the next number.
- When working on anything to do with the prompt cache (and whenever the user asks), look at
  `~/.tuska-dev/cache-anomalies.jsonl` and tell the user what is in it. `npm run dogfood` adds a line when a reply does
  not fit what Tuska believes about the cache (and shows a banner once they add up to a suspicion): `unknown-lifetime` means the CLI reports lifetimes in a new form;
  several `early-miss` lines suggest the cache no longer lasts as long as we show (one alone proves little).
- Run `npm run build`, `npm test` and `npm run test:e2e` before finishing. See [CONTRIBUTING.md](CONTRIBUTING.md).
