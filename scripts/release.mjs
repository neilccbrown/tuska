#!/usr/bin/env node
// Release tooling. Versions are `YYYY.MMDD.N` (MMDD without zero padding, so 4 Dec 2026 is `2026.1204`, 5 Jan is
// `2026.105`; N counts releases made that day from 1). Git tags are the only source of truth:
//   release candidate  v2026.1204.1-rc.1, -rc.2, ...
//   release            v2026.1204.1  (tagged directly, or on the commit of the candidate it promotes)
// Pushing a `v*` tag triggers .github/workflows/electron.yml, which builds and publishes a GitHub release.
// Nothing is tagged unless CI has passed on the commit (asked with `gh`), and the workflow runs CI again before publishing.
//
//   node scripts/release.mjs rc                  tag HEAD as the next release candidate and push the tag
//   node scripts/release.mjs release             tag HEAD as the next release and push the tag (no candidate)
//   node scripts/release.mjs promote [rc-tag]    tag a candidate's commit as the release (default: open candidate)
//   node scripts/release.mjs status              show the latest candidate and release
//   add --dry-run to print what would happen without tagging or pushing
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const TAG = /^v(\d{4})\.(\d{3,4})\.(\d+)(?:-rc\.(\d+))?$/

export function parseTag(tag) {
  const m = TAG.exec(tag)
  if (!m) return null
  return { tag, year: +m[1], day: +m[2], n: +m[3], rc: m[4] === undefined ? null : +m[4] }
}

/** `2026.1204` for 4 December 2026 (UTC, so the answer does not depend on where the tag is made). */
export function datePrefix(now = new Date()) {
  return `${now.getUTCFullYear()}.${(now.getUTCMonth() + 1) * 100 + now.getUTCDate()}`
}

/** Orders tags by version; a candidate sorts before its own release. */
export function compareTags(a, b) {
  const x = parseTag(a)
  const y = parseTag(b)
  return (
    x.year - y.year ||
    x.day - y.day ||
    x.n - y.n ||
    (x.rc ?? Infinity) - (y.rc ?? Infinity)
  )
}

/** The next candidate tag: another candidate of today's open release, or rc.1 of a new one. */
export function nextRcTag(tags, now = new Date()) {
  const prefix = datePrefix(now)
  const today = tags
    .map(parseTag)
    .filter((t) => t && `${t.year}.${t.day}` === prefix)
  const finals = new Set(today.filter((t) => t.rc === null).map((t) => t.n))
  const highest = Math.max(0, ...today.map((t) => t.n))
  if (highest === 0 || finals.has(highest)) return `v${prefix}.${highest + 1}-rc.1`
  const lastRc = Math.max(...today.filter((t) => t.n === highest && t.rc !== null).map((t) => t.rc))
  return `v${prefix}.${highest}-rc.${lastRc + 1}`
}

/** The tag for releasing without a candidate: the version being prepared today, or else the day's next one. */
export function nextReleaseTag(tags, now = new Date()) {
  return releaseTagFor(nextRcTag(tags, now))
}

/** The release tag for a candidate tag: the same version without `-rc.N`. */
export function releaseTagFor(rcTag) {
  const t = parseTag(rcTag)
  if (!t || t.rc === null) throw new Error(`${rcTag} is not a release candidate tag (expected vYYYY.MMDD.N-rc.M)`)
  return rcTag.replace(/-rc\.\d+$/, '')
}

/** The newest candidate, unless it or a later version has been released; undefined if there is none. */
export function latestOpenRc(tags) {
  const valid = tags.filter((t) => parseTag(t))
  // A candidate sorts before its own release, so the newest tag being a candidate means nothing has overtaken it.
  const newest = valid.sort(compareTags).at(-1)
  return newest && parseTag(newest).rc !== null ? newest : undefined
}

/** Why a commit may not be tagged, given its CI runs (newest first, as `gh run list` gives them); undefined if CI passed. */
export function ciProblem(runs) {
  const latest = runs[0]
  if (!latest) return 'CI has not run on it; push it and wait for CI'
  if (latest.status !== 'completed') return 'CI has not finished on it yet'
  if (latest.conclusion !== 'success') return `CI did not pass on it (${latest.conclusion}): ${latest.url}`
}

function requireCiSuccess(sha) {
  let runs
  try {
    runs = JSON.parse(execFileSync('gh', ['run', 'list', '--workflow', 'ci.yml', '--event', 'push', '--commit', sha, '--json', 'status,conclusion,url'], { encoding: 'utf8' }))
  } catch (e) {
    throw new Error(`Cannot tell whether CI passed, so not tagging. Is \`gh\` installed and signed in? ${e.message}`)
  }
  const problem = ciProblem(runs)
  if (problem) throw new Error(`Not tagging ${sha.slice(0, 7)}: ${problem}`)
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

function main(argv) {
  const dryRun = argv.includes('--dry-run')
  const [command, arg] = argv.filter((a) => a !== '--dry-run')

  git('fetch', '--tags', '--quiet', 'origin')
  const tags = git('tag', '--list', 'v*').split('\n').filter(Boolean)

  if (command === 'status') {
    const valid = tags.filter((t) => parseTag(t)).sort(compareTags)
    const finals = valid.filter((t) => parseTag(t).rc === null)
    console.log(`Latest release: ${finals.at(-1) ?? 'none'}`)
    console.log(`Open candidate: ${latestOpenRc(tags) ?? 'none'}`)
    return
  }

  let tag
  let commit
  if (command === 'rc' || command === 'release') {
    // `release` used to take a candidate; refuse rather than quietly release HEAD instead.
    if (arg) throw new Error(`\`${command}\` tags HEAD and takes no tag; to release a candidate use \`promote ${arg}\``)
    // A commit may go from candidate to release, but is never tagged twice as the same kind or made a candidate after release.
    const existing = git('tag', '--points-at', 'HEAD', '--list', 'v*').split('\n').filter((t) => parseTag(t) && (command === 'rc' || parseTag(t).rc === null))
    if (existing.length) throw new Error(`HEAD is already tagged ${existing.join(', ')}; make a new commit first`)
    if (git('status', '--porcelain')) throw new Error('The working tree has uncommitted changes; commit them first')
    tag = command === 'rc' ? nextRcTag(tags) : nextReleaseTag(tags)
    commit = 'HEAD'
  } else if (command === 'promote') {
    const rc = arg ?? latestOpenRc(tags)
    if (!rc) throw new Error('There is no open candidate; use `release` to release HEAD')
    if (!tags.includes(rc)) throw new Error(`No such tag: ${rc}`)
    tag = releaseTagFor(rc)
    if (tags.includes(tag)) throw new Error(`${tag} already exists`)
    commit = `${rc}^{commit}`
  } else {
    throw new Error('Usage: release.mjs rc | release | promote [rc-tag] | status  [--dry-run]')
  }

  requireCiSuccess(git('rev-parse', commit))
  const sha = git('rev-parse', '--short', commit)
  console.log(`${dryRun ? 'Would tag' : 'Tagging'} ${sha} as ${tag}`)
  if (dryRun) return
  git('tag', '-a', tag, commit, '-m', tag)
  git('push', 'origin', tag)
  console.log(`Pushed ${tag}; the Electron workflow will build and publish it.`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main(process.argv.slice(2))
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  }
}
