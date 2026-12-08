import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { commitDiff, commitSummaryPrompt, MAX_DIFF, summarizeCommit } from '../../electron/commitSummary'
import { checkoutHistory, commitDetail, projectDir, projectHistory } from '../../electron/history'
import { layoutGraph, type Graph } from '../../src/model/gitGraph'
import { git, makeRepo, tmpDir } from './helpers'

const commits = (spec: string) => spec.split(' ').map((s) => {
  const [sha, parents] = s.split(':')
  return { sha, parents: parents ? parents.split(',') : [] }
})
const lanes = (g: Graph) => g.rows.map((r) => r.lane)
const lines = (g: Graph, row: number) => g.rows[row].lines.map((l) => `${l.part} ${l.from}-${l.to}`)

describe('layoutGraph', () => {
  it('handles no commits', () => expect(layoutGraph([])).toEqual({ rows: [], width: 0 }))

  it('keeps a straight history in one lane and colour, ending at the root', () => {
    const g = layoutGraph(commits('c:b b:a a'))
    expect(lanes(g)).toEqual([0, 0, 0])
    expect(g.width).toBe(1)
    expect(new Set(g.rows.flatMap((r) => r.lines.map((l) => l.color)))).toEqual(new Set([0]))
    expect(lines(g, 0)).toEqual(['bottom 0-0'])
    expect(lines(g, 2)).toEqual(['top 0-0'])
  })

  it('opens a second lane for a merge and closes it where the branch started', () => {
    const g = layoutGraph(commits('m:a,b b:base a:base base'))
    expect(lanes(g)).toEqual([0, 1, 0, 0])
    expect(lines(g, 0)).toEqual(['bottom 0-0', 'bottom 0-1'])
    expect(lines(g, 1)).toEqual(['full 0-0', 'top 1-1', 'bottom 1-1'])
    expect(lines(g, 3)).toEqual(['top 0-0', 'top 1-0'])
    expect(g.rows[1].color).not.toBe(g.rows[0].color)
  })

  it('gives a second branch tip its own lane, and reuses a lane once it is free', () => {
    const g = layoutGraph(commits('x:base y:base base:r z:r r'))
    expect(lanes(g)).toEqual([0, 1, 0, 1, 0])
    expect(g.width).toBe(2)
  })

  it('joins a merged parent to a line already heading to it', () => {
    const g = layoutGraph(commits('a:p m:q,p q:p p'))
    expect(lines(g, 1)).toEqual(['full 0-0', 'bottom 1-1', 'bottom 1-0'])
    expect(g.width).toBe(2)
  })

  it('draws a lane for every parent of an octopus merge, and runs unlisted parents off the bottom', () => {
    const g = layoutGraph(commits('m:a,b,c a:gone'))
    expect(g.width).toBe(3)
    expect(lines(g, 1)).toEqual(['top 0-0', 'full 1-1', 'full 2-2', 'bottom 0-0'])
  })
})

describe('reading history', () => {
  let origin: string, checkout: string, root: string
  const run = (cmd: string) => git(origin, cmd)
  const commit = (name: string, content = name) => {
    fs.writeFileSync(path.join(origin, name), content + '\n')
    run('add -A')
    run(`commit -qm "add ${name}"`)
  }
  const previous = process.env.TUSKA_ALLOW_LOCAL_GIT
  beforeAll(() => {
    process.env.TUSKA_ALLOW_LOCAL_GIT = '1'
    origin = makeRepo()
    run('branch -M main')
    run('checkout -qb side')
    commit('side.txt')
    run('checkout -q main')
    commit('main.txt')
    run('merge -q --no-ff side -m "merge side, with a comma"')
    run('tag -a v1 -m v1')
    run('checkout -qb doomed')
    commit('doomed.txt')
    run('checkout -q main')
    run('mv main.txt "re named ü.txt"')
    run('rm -q side.txt')
    run('commit -qm rename')
    checkout = tmpDir()
    git(checkout, `clone -q "${origin}" .`)
    root = tmpDir()
  })
  afterAll(() => {
    if (previous === undefined) delete process.env.TUSKA_ALLOW_LOCAL_GIT
    else process.env.TUSKA_ALLOW_LOCAL_GIT = previous
  })

  it('lists a checkout’s commits, children first, with parents and labels', async () => {
    const { commits: list, truncated } = await checkoutHistory(checkout)
    expect(truncated).toBe(false)
    expect(list).toHaveLength(6)
    const seen = new Set<string>()
    for (const c of list) {
      for (const p of c.parents) expect(seen.has(p), `${c.subject} listed after its parent`).toBe(false)
      seen.add(c.sha)
    }
    const by = (subject: string) => list.find((c) => c.subject === subject)!
    expect(by('merge side, with a comma').parents).toHaveLength(2)
    expect(by('merge side, with a comma').refs).toEqual([{ name: 'v1', kind: 'tag' }])
    expect(by('rename').refs).toEqual(expect.arrayContaining([{ name: 'main', kind: 'branch', current: true }, { name: 'origin/main', kind: 'remote' }]))
    expect(by('rename').refs.map((r) => r.name)).not.toContain('origin/HEAD')
    expect(by('rename').author).toBe('t')
    expect(Date.parse(by('rename').date)).not.toBeNaN()
  })

  it('stops at the limit and says there is more', async () => {
    const some = await checkoutHistory(checkout, 2)
    expect(some.commits).toHaveLength(2)
    expect(some.truncated).toBe(true)
    expect((await checkoutHistory(checkout, 6)).truncated).toBe(false)
  })

  it('labels a detached HEAD and includes commits only it can reach', async () => {
    const dir = tmpDir()
    git(dir, `clone -q "${origin}" .`)
    git(dir, 'checkout -q --detach')
    git(dir, 'commit -q --allow-empty -m loose')
    const { commits: list } = await checkoutHistory(dir)
    expect(list.find((c) => c.subject === 'loose')!.refs).toEqual([{ name: 'HEAD', kind: 'head' }])
  })

  it('marks the commits that are on no remote branch', async () => {
    const dir = tmpDir()
    git(dir, `clone -q "${origin}" .`)
    const local = async () => (await checkoutHistory(dir)).commits.filter((c) => c.localOnly).map((c) => c.subject).sort()
    expect(await local()).toEqual([])
    git(dir, 'commit -q --allow-empty -m unpushed')
    git(dir, 'checkout -qb other HEAD~1')
    git(dir, 'commit -q --allow-empty -m "other branch"')
    git(dir, 'checkout -q --detach')
    git(dir, 'commit -q --allow-empty -m detached')
    git(dir, 'tag local-tag')
    expect(await local()).toEqual(['detached', 'other branch', 'unpushed'])
    git(dir, 'update-ref refs/remotes/origin/other other') // as a push would
    expect(await local()).toEqual(['detached', 'unpushed'])
  })

  it('marks everything in a repository that has no remote', async () => {
    const dir = makeRepo()
    expect((await checkoutHistory(dir)).commits.map((c) => c.localOnly)).toEqual([true])
  })

  it('is empty for a repository with no commits', async () => {
    const dir = tmpDir()
    git(dir, 'init -q')
    expect(await checkoutHistory(dir)).toEqual({ commits: [], truncated: false })
  })

  it('lists what a commit changed: renames, spaces and non-ASCII names, deletions, merges and the first commit', async () => {
    const { commits: list } = await checkoutHistory(checkout)
    const files = async (subject: string) => (await commitDetail(checkout, list.find((c) => c.subject === subject)!.sha)).files
    expect(await files('rename')).toEqual(expect.arrayContaining([{ status: 'R', from: 'main.txt', path: 're named ü.txt' }, { status: 'D', path: 'side.txt' }]))
    expect(await files('merge side, with a comma')).toEqual([{ status: 'A', path: 'side.txt' }])
    expect(await files('init')).toEqual([{ status: 'A', path: 'README.md' }])
  })

  it('gives the rest of a commit message, keeping its paragraphs', async () => {
    const dir = makeRepo()
    const head = async () => commitDetail(dir, (await checkoutHistory(dir)).commits[0].sha)
    expect(await head()).toMatchObject({ subject: 'init', body: '' })
    git(dir, 'commit -q --allow-empty -m "Subject line" -m "First paragraph." -m "Second, with ü."')
    expect(await head()).toEqual({ subject: 'Subject line', body: 'First paragraph.\n\nSecond, with ü.', files: [], truncated: false })
  })

  it('collects the diff for a summary, cutting a huge one short and saying so', async () => {
    const dir = makeRepo()
    const head = async () => (await checkoutHistory(dir)).commits[0].sha
    const small = await commitDiff(dir, await head())
    expect(small.truncated).toBe(false)
    expect(small.text).toContain('+hello')
    expect(commitSummaryPrompt('init', small)).not.toContain('cut off')

    fs.writeFileSync(path.join(dir, 'big.txt'), 'x'.repeat(99) .concat('\n').repeat(300_000)) // 30 MB: more than git() would buffer
    git(dir, 'add -A')
    git(dir, 'commit -qm big')
    const big = await commitDiff(dir, await head())
    expect(big.truncated).toBe(true)
    expect(big.text).toHaveLength(MAX_DIFF)
    expect(commitSummaryPrompt('big', big)).toContain('cut off')
  })

  it('does not run a diff program that the checkout’s config names', async () => {
    const dir = makeRepo()
    git(dir, 'config diff.external "touch ran-external"')
    git(dir, 'config diff.x.textconv "touch ran-textconv;"')
    fs.writeFileSync(path.join(dir, '.git/info/attributes'), '* diff=x\n')
    await commitDiff(dir, (await checkoutHistory(dir)).commits[0].sha)
    expect(fs.readdirSync(dir).sort()).toEqual(['.git', 'README.md'])
  })

  it('will not summarise anything but a commit id', async () => {
    await expect(summarizeCommit(checkout, '--all', 'claude')).rejects.toThrow('Invalid commit')
  })

  it('refuses anything but a full commit id', async () => {
    for (const bad of ['HEAD', '--output=/tmp/x', 'abc', '', `${'a'.repeat(40)} --all`]) await expect(commitDetail(checkout, bad)).rejects.toThrow('Invalid commit')
    await expect(commitDetail(checkout, 'a'.repeat(40))).rejects.toThrow()
  })

  it('shows the project’s history as the remote has it now, without branches deleted there', async () => {
    const url = `file://${origin}`
    const before = await projectHistory(root, url)
    expect(before.commits.flatMap((c) => c.refs.map((r) => r.name))).toEqual(expect.arrayContaining(['main', 'doomed', 'v1']))
    expect(before.commits.flatMap((c) => c.refs).some((r) => r.current)).toBe(false)
    expect(before.commits.some((c) => c.localOnly)).toBe(false)
    run('branch -qD doomed')
    const after = await projectHistory(root, url)
    expect(after.commits.map((c) => c.subject)).not.toContain('add doomed.txt')
    expect(after.commits).toHaveLength(before.commits.length - 1)
    expect((await commitDetail(projectDir(root, url), after.commits[0].sha)).files.length).toBeGreaterThan(0)
  })

  it('refuses a disallowed URL, and file lookups before the project has been fetched', async () => {
    await expect(projectHistory(root, 'ext::sh -c id')).rejects.toThrow('Invalid Git URL')
    expect(() => projectDir(root, 'ext::sh -c id')).toThrow('Invalid Git URL')
    expect(() => projectDir(tmpDir(), `file://${origin}`)).toThrow('not been fetched')
  })
})
