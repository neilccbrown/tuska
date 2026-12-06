import { git } from './planet'

/**
 * Facts about how a repository is worked on, read from its history (the planet, a bare repository), so the new-project
 * wizard can suggest sensible settings. Only facts live here; what to suggest from them is decided in src/model/workflow.ts.
 */
export interface RepoWorkflow {
  /** The remote's default branch (the planet's HEAD). Undefined for an empty repository. */
  defaultBranch?: string
  /** How many of the latest commits on the default branch (following first parents) were looked at. */
  sampled: number
  /** How many of those arrived through a pull or merge request (a merge commit, or a squash commit named after one). */
  viaPr: number
  /** The CI service the repository is set up for, e.g. "GitHub Actions". */
  ci?: string
  /** A branch such as `develop` that contains the default branch and is ahead of it: where the work is integrated. */
  integrationBranch?: string
}

const SAMPLE = 30
const INTEGRATION_NAMES = ['develop', 'dev', 'development']

/** Top-level files or folders that mean a CI service is configured. */
const CI_FILES: [string, string][] = [
  ['.gitlab-ci.yml', 'GitLab CI'], ['.circleci', 'CircleCI'], ['.travis.yml', 'Travis CI'], ['azure-pipelines.yml', 'Azure Pipelines'],
  ['Jenkinsfile', 'Jenkins'], ['bitbucket-pipelines.yml', 'Bitbucket Pipelines'], ['.drone.yml', 'Drone'], ['.buildkite', 'Buildkite'],
]

/** True for a commit message that says the commit came in through a pull request (GitHub) or merge request (GitLab). */
export function isPrCommit(message: string): boolean {
  const subject = message.split('\n', 1)[0]
  return /^Merge pull request #\d+/.test(subject)
    || /\(#\d+\)\s*$/.test(subject) // GitHub squash and rebase merges
    || /\(!\d+\)\s*$/.test(subject) // GitLab's equivalent
    || /^Merge branch '.+' into '.+'/.test(subject) // GitLab merge requests
    || /^See merge request \S+!\d+/m.test(message)
}

const tryGit = (dir: string, args: string[]) => git(dir, args, 10000).then((o) => o.trim(), () => '')

export async function inferWorkflow(planet: string): Promise<RepoWorkflow> {
  const defaultBranch = (await tryGit(planet, ['symbolic-ref', '--short', 'HEAD'])) || undefined
  const log = defaultBranch ? await tryGit(planet, ['log', '--first-parent', `-n${SAMPLE}`, '--format=%B%x1e', `refs/heads/${defaultBranch}`]) : ''
  const messages = log.split('\x1e').map((m) => m.trim()).filter(Boolean)
  const viaPr = messages.filter(isPrCommit).length

  const top = new Set((await tryGit(planet, ['ls-tree', '--name-only', 'HEAD'])).split('\n').filter(Boolean))
  let ci = CI_FILES.find(([f]) => top.has(f))?.[1]
  if (!ci && top.has('.github') && (await tryGit(planet, ['ls-tree', '--name-only', 'HEAD', '.github/workflows/']))) ci = 'GitHub Actions'

  let integrationBranch: string | undefined
  if (defaultBranch) {
    for (const b of INTEGRATION_NAMES.filter((n) => n !== defaultBranch)) {
      if (!(await tryGit(planet, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]))) continue
      const ahead = Number(await tryGit(planet, ['rev-list', '--count', `refs/heads/${defaultBranch}..refs/heads/${b}`])) > 0
      const contains = await git(planet, ['merge-base', '--is-ancestor', `refs/heads/${defaultBranch}`, `refs/heads/${b}`], 10000).then(() => true, () => false)
      if (ahead && contains) { integrationBranch = b; break }
    }
  }
  return { defaultBranch, sampled: messages.length, viaPr, ci, integrationBranch }
}
