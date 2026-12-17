// Decides, from the jobs of the Electron workflow run, whether the Mac build counts. Used by the `plan` job (should the
// Mac tests run?) and by `publish` (is everything good enough to release?).
//
// A Mac job that FAILED always blocks. A Mac job that never ran (cancelled, e.g. GitHub found no macOS runner, or
// skipped) means the Mac build is missing: a release candidate goes out without it; a full release does not. Any
// other system's job that is not a success blocks, whatever the tag.
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MAC = /\(macos-latest\)/

/**
 * @param {{ name: string, conclusion: string | null }[]} jobs the jobs of the run, as the GitHub API lists them
 * @param {{ candidate: boolean, only?: RegExp }} options `only` narrows which jobs are considered by name
 * @returns {{ ok: boolean, macBuilt: boolean, problems: string[] }}
 */
export function judge(jobs, { candidate, only = /^(Package|Test) / }) {
  const problems = []
  const mac = []
  for (const { name, conclusion } of jobs) {
    if (!only.test(name)) continue
    if (!MAC.test(name)) {
      if (conclusion !== 'success') problems.push(`${name}: ${conclusion ?? 'unfinished'}`)
      continue
    }
    mac.push(conclusion)
    if (conclusion === 'success') continue
    const neverRan = conclusion === 'cancelled' || conclusion === 'skipped'
    if (!neverRan) problems.push(`${name}: ${conclusion ?? 'unfinished'}`)
    else if (!candidate) problems.push(`${name}: ${conclusion}, and a release needs its Mac build`)
  }
  return { ok: problems.length === 0, macBuilt: mac.length > 0 && mac.every((c) => c === 'success'), problems }
}

/** The test legs to run: the Mac ones only when there is a Mac package to test. */
export function testLegs(legs, macBuilt) {
  return macBuilt ? legs : legs.filter((leg) => leg.os !== 'macos-latest')
}

function runJobs() {
  const url = `repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}/attempts/${process.env.GITHUB_RUN_ATTEMPT}/jobs?per_page=100`
  const out = execFileSync('gh', ['api', '--paginate', url, '--jq', '.jobs[] | {name, conclusion}'], { encoding: 'utf8' })
  return out.split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`)
  console.log(`${name}=${value}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const stage = process.argv[2]
  const candidate = /-rc\./.test(process.env.GITHUB_REF_NAME ?? '')
  const jobs = runJobs()
  if (stage === 'plan') {
    // After packaging: if the Mac package is not there, do not try to test it.
    const { ok, macBuilt, problems } = judge(jobs, { candidate, only: /^Package / })
    problems.forEach((p) => console.log(`::error::${p}`))
    output('tests', JSON.stringify(testLegs(JSON.parse(readFileSync('.github/electron-tests.json', 'utf8')), macBuilt)))
    if (!ok) process.exit(1)
  } else if (stage === 'publish') {
    const { ok, macBuilt, problems } = judge(jobs, { candidate })
    problems.forEach((p) => console.log(`::error::${p}`))
    if (!macBuilt && ok) console.log('::warning::Publishing the candidate without a Mac build')
    output('mac', macBuilt ? 'yes' : 'no')
    if (!ok) process.exit(1)
  } else {
    console.error('usage: ci-gate.mjs plan|publish')
    process.exit(2)
  }
}
