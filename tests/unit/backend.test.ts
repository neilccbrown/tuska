import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AgentRunner, updateCheckout, cloneRepo, sessionExists, getRepoState, getRepoDiff, refreshProjectPlanet, permissionMode, pushSnapshot, repoNameFromUrl, validateCheckout, validateSend } from '../../electron/agent'
import { INSTALL_MARKER, requestRestart, updateSelf } from '../../electron/dogfood'
import { classifyRuns, parseGitHubRepo } from '../../electron/github'
import { githubSearchQuery, listIssues, mapGitHubIssues, type IssueTracker } from '../../electron/issues'
import { loadState, saveState } from '../../electron/state'
import { scriptBin } from '../scriptBin'
import { git, makeRepo, tmpDir } from './helpers'

const FAKE_CLAUDE = scriptBin(path.resolve('tests/fixtures/fake-claude.mjs'))
let origin: string, root: string

beforeAll(() => {
  origin = makeRepo()
  root = tmpDir('tuska-checkouts-')
  process.env.CLAUDE_BIN = FAKE_CLAUDE
})
afterAll(() => {
  fs.rmSync(origin, { recursive: true, force: true })
  fs.rmSync(root, { recursive: true, force: true })
})

describe('cloneRepo', () => {
  it('clones into <root>/<repo>/<taskId> and reports git progress', async () => {
    const lines: string[] = []
    const dest = await cloneRepo(root, 'task1', `file://${origin}`, (l) => lines.push(l))
    expect(dest).toBe(path.join(root, repoNameFromUrl(origin), 'task1'))
    expect(fs.existsSync(path.join(dest, 'README.md'))).toBe(true)
    expect(lines.some((l) => l.startsWith('Cloning into'))).toBe(true)
  })
  it('refuses to reuse an existing checkout', async () => {
    await expect(cloneRepo(root, 'task1', `file://${origin}`)).rejects.toThrow(/already exists/)
  })
  it.each([['--upload-pack=evil'], ['-c'], ['has space']])('rejects the dangerous URL %j', async (url) => {
    await expect(cloneRepo(root, 'x', url)).rejects.toThrow('Invalid Git URL')
  })
  it.each([['../escape'], ['a/b'], ['']])('rejects the task id %j', async (id) => {
    await expect(cloneRepo(root, id, `file://${origin}`)).rejects.toThrow('Invalid task id')
  })
  it('reports git’s fatal message and leaves no partial checkout', async () => {
    await expect(cloneRepo(root, 'bad', 'file:///nonexistent/repo')).rejects.toThrow(/fatal:/)
    expect(fs.existsSync(path.join(root, 'repo', 'bad'))).toBe(false)
  })
})

describe('getRepoState', () => {
  it('lists the tracked files the +/- counts come from, with their text on both sides', async () => {
    const dest = await cloneRepo(root, 'diff1', `file://${origin}`)
    const before = fs.readFileSync(path.join(dest, 'README.md'), 'utf8')
    fs.appendFileSync(path.join(dest, 'README.md'), 'x\n')
    fs.writeFileSync(path.join(dest, 'new.txt'), 'y\n')
    expect(await getRepoDiff(dest)).toEqual([{ path: 'README.md', status: 'modified', before, after: before + 'x\n' }]) // untracked new.txt isn't counted...
    git(dest, 'add new.txt')
    expect(await getRepoDiff(dest)).toContainEqual({ path: 'new.txt', status: 'added', before: '', after: 'y\n' }) // ...until it is git-added
  })

  it('detects uncommitted files, unpushed commits and stashes', async () => {
    const dest = await cloneRepo(root, 'state1', `file://${origin}`)
    expect(await getRepoState(dest)).toMatchObject({ uncommitted: 0, unpushed: 0, stashes: 0, head: expect.stringMatching(/^[0-9a-f]{40}$/) })

    fs.appendFileSync(path.join(dest, 'README.md'), 'x\n')
    fs.writeFileSync(path.join(dest, 'new.txt'), 'y')
    expect((await getRepoState(dest)).uncommitted).toBe(2) // modified + untracked
    expect(await getRepoState(dest)).toMatchObject({ added: 1, removed: 0 }) // untracked new.txt isn't counted...
    git(dest, 'add new.txt')
    expect(await getRepoState(dest)).toMatchObject({ added: 2, removed: 0 }) // ...until it is git-added

    git(dest, 'add -A'); git(dest, 'commit -qm c')
    expect(await getRepoState(dest)).toMatchObject({ uncommitted: 0, unpushed: 1, stashes: 0, head: expect.stringMatching(/^[0-9a-f]{40}$/) })

    git(dest, 'checkout -q -b side'); fs.writeFileSync(path.join(dest, 'z.txt'), 'z'); git(dest, 'add -A'); git(dest, 'commit -qm c2'); git(dest, 'checkout -q -')
    expect((await getRepoState(dest)).unpushed).toBe(2) // commits on other branches count too

    fs.appendFileSync(path.join(dest, 'README.md'), 'q\n'); git(dest, 'stash -q')
    expect((await getRepoState(dest)).stashes).toBe(1)
  })
  it('measures against the configured target branch, falling back to origin when it does not exist', async () => {
    const dest = await cloneRepo(root, 'state-target', `file://${origin}`)
    fs.writeFileSync(path.join(dest, 'a.txt'), '1\n'); git(dest, 'add -A'); git(dest, 'commit -qm a')
    git(dest, 'remote add upstream ' + origin); git(dest, 'fetch -q upstream')
    fs.writeFileSync(path.join(dest, 'b.txt'), '1\n2\n'); git(dest, 'add -A'); git(dest, 'commit -qm b')
    git(dest, 'branch -f mid HEAD~1')
    expect(await getRepoState(dest)).toMatchObject({ added: 3 }) // default: origin's branch
    expect(await getRepoState(dest, 'mid')).toMatchObject({ added: 2 }) // only b.txt is beyond "mid"
    expect(await getRepoState(dest, 'upstream/main')).toMatchObject({ added: 3 })
    expect(await getRepoState(dest, 'nope/missing')).toMatchObject({ added: 3 }) // unknown: falls back
    expect(await getRepoState(dest, '--output=x')).toMatchObject({ added: 3 }) // option-like: ignored
  })
  it('rejects a directory that is not a repository', async () => {
    await expect(getRepoState(tmpDir())).rejects.toThrow()
  })
})

describe('refreshProjectPlanet', () => {
  it('only accepts a whole number of minutes, at least one, and a valid Git URL', async () => {
    for (const bad of [0, -5, 1.5, '10', undefined, NaN, 1e9]) await expect(refreshProjectPlanet(root, `file://${origin}`, bad), String(bad)).rejects.toThrow(/Invalid interval/)
    await expect(refreshProjectPlanet(root, '--evil', 10)).rejects.toThrow(/Invalid Git URL/)
    expect(await refreshProjectPlanet(root, `file://${tmpDir()}`, 10)).toBe(false) // no planet for that project yet: nothing to refresh
  })
})

describe('updateCheckout (the pool pulls a waiting checkout up to date)', () => {
  let src: string, url: string
  const head = (dir: string) => git(dir, 'rev-parse HEAD').toString().trim()
  const commitToSource = (file: string) => { fs.writeFileSync(path.join(src, file), 'x\n'); git(src, 'add -A'); git(src, `commit -qm ${file}`) }
  beforeAll(() => { src = makeRepo(); url = `file://${src}` })
  afterAll(() => fs.rmSync(src, { recursive: true, force: true }))

  it('reports no change, and moves nothing, when the project has not moved', async () => {
    const co = await cloneRepo(root, 'upd-same', url)
    const before = head(co)
    expect(await updateCheckout(root, co, url)).toEqual({ changed: false })
    expect(head(co)).toBe(before)
  })
  it('fast-forwards to new commits and reports the change', async () => {
    const co = await cloneRepo(root, 'upd-new', url)
    commitToSource('a.txt')
    expect(await updateCheckout(root, co, url)).toEqual({ changed: true })
    expect(head(co)).toBe(head(src))
    expect(fs.existsSync(path.join(co, 'a.txt'))).toBe(true)
    expect(await updateCheckout(root, co, url)).toEqual({ changed: false }) // and only once
  })
  it('catches up with several commits made while it waited, as after a long time', async () => {
    const co = await cloneRepo(root, 'upd-many', url)
    for (const f of ['m1.txt', 'm2.txt', 'm3.txt']) commitToSource(f)
    expect((await updateCheckout(root, co, url)).changed).toBe(true)
    expect(head(co)).toBe(head(src))
    expect(fs.existsSync(path.join(co, 'm3.txt'))).toBe(true)
  })
  it('does not throw, or change anything, when the remote cannot be reached', async () => {
    const gone = makeRepo()
    const goneUrl = `file://${gone}`
    const co = await cloneRepo(root, 'upd-offline', goneUrl)
    const before = head(co)
    fs.rmSync(gone, { recursive: true, force: true })
    expect(await updateCheckout(root, co, goneUrl)).toEqual({ changed: false })
    expect(head(co)).toBe(before)
  })
  it('leaves a checkout that has diverged alone (fast-forward only: it never merges or overwrites)', async () => {
    const co = await cloneRepo(root, 'upd-diverged', url)
    git(co, 'config user.email t@t'); git(co, 'config user.name t')
    fs.writeFileSync(path.join(co, 'mine.txt'), 'mine\n'); git(co, 'add -A'); git(co, 'commit -qm mine')
    const mine = head(co)
    commitToSource('theirs.txt')
    expect(await updateCheckout(root, co, url)).toEqual({ changed: false })
    expect(head(co)).toBe(mine)
  })
  it('keeps uncommitted changes in the way of the update from being overwritten', async () => {
    const co = await cloneRepo(root, 'upd-dirty', url)
    fs.writeFileSync(path.join(co, 'README.md'), 'local edit\n')
    fs.writeFileSync(path.join(src, 'README.md'), 'remote edit\n'); git(src, 'add -A'); git(src, 'commit -qm readme')
    await updateCheckout(root, co, url)
    expect(fs.readFileSync(path.join(co, 'README.md'), 'utf8')).toBe('local edit\n')
  })
  it('validates its arguments', async () => {
    const co = await cloneRepo(root, 'upd-valid', url)
    await expect(updateCheckout(root, co, '--evil')).rejects.toThrow(/Invalid Git URL/)
    await expect(updateCheckout(root, co, url, 5 as any)).rejects.toThrow(/Invalid upstream/)
    await expect(updateCheckout(root, '/etc', url)).rejects.toThrow(/not found/)
    await expect(updateCheckout(root, path.join(root, '..'), url)).rejects.toThrow(/not found/)
  })
})

describe('path validation', () => {
  it('only accepts existing directories inside the checkouts root', () => {
    expect(validateCheckout(root, path.join(root, repoNameFromUrl(origin), 'task1'))).toContain(root)
    for (const bad of ['/etc', root, path.join(root, '..', 'etc'), path.join(root, 'missing'), undefined])
      expect(() => validateCheckout(root, bad), String(bad)).toThrow(/not found/)
  })
  it('validates send requests', () => {
    const cwd = path.join(root, repoNameFromUrl(origin), 'task1')
    const ok = { taskId: 'task1', cwd, sessionId: '123e4567-e89b-42d3-a456-426614174000', resume: false, prompt: 'hi' }
    expect(validateSend(root, ok).req).toMatchObject({ cwd, resume: false, prompt: 'hi' })
    expect(() => validateSend(root, { ...ok, sessionId: '--evil' })).toThrow('Invalid session id')
    expect(() => validateSend(root, { ...ok, taskId: '../x' })).toThrow('Invalid task id')
    expect(() => validateSend(root, { ...ok, cwd: '/etc' })).toThrow(/not found/)
  })
})

describe('AgentRunner (with the fake claude)', () => {
  const run = (taskId: string, req: { cwd: string; sessionId: string; resume: boolean; prompt: string }) =>
    new Promise<any[]>((resolve) => {
      const events: any[] = []
      const runner = new AgentRunner((_id, ev) => { events.push(ev); if ((ev as any).type === 'process_exit') resolve(events) })
      runner.send(taskId, req)
    })

  it('starts a session, then resumes it, in the checkout directory', async () => {
    const cwd = await cloneRepo(root, 'agent1', `file://${origin}`)
    const sessionId = '123e4567-e89b-42d3-a456-426614174111'
    const first = await run('agent1', { cwd, sessionId, resume: false, prompt: 'first' })
    const second = await run('agent1', { cwd, sessionId, resume: true, prompt: 'second' })

    const text = (evs: any[]) => evs.find((e) => e.type === 'text').text
    expect(text(first)).toContain('Session was new')
    expect(text(second)).toContain('Session was resumed')
    expect(first.find((e) => e.type === 'session').cwd).toBe(fs.realpathSync.native(cwd))
    expect(first.at(-1)).toMatchObject({ type: 'process_exit', code: 0 })
    // the fake mimics Claude's cumulative total vs. per-prompt figure
    const cost = (evs: any[]) => evs.find((e) => e.type === 'result')
    expect(cost(second).totalCostUsd).toBeCloseTo(0.02)
    expect(cost(second).costUsd).toBeCloseTo(0.01)
  })

  it('starts the agent with the user’s settings only, and with the sandbox only when asked', async () => {
    const cwd = await cloneRepo(root, 'agent-sbx', `file://${origin}`)
    const reply = async (id: string, sessionId: string) => {
      const evs = await run(id, { cwd, sessionId, resume: false, prompt: 'which settings, which sandbox' })
      return evs.find((e) => e.type === 'text').text as string
    }
    const off = await reply('agent-sbx', '123e4567-e89b-42d3-a456-426614174444')
    expect(off).toContain('Settings sources: user')
    expect(off).toContain('Sandbox: off')

    process.env.TUSKA_SANDBOX = '1'
    try {
      expect(await reply('agent-sbx2', '123e4567-e89b-42d3-a456-426614174555')).toContain('Sandbox: on')
    } finally { delete process.env.TUSKA_SANDBOX }

    process.env.TUSKA_TRUST_PROJECT_CONFIG = '1'
    try {
      expect(await reply('agent-sbx3', '123e4567-e89b-42d3-a456-426614174666')).toContain('Settings sources: default')
    } finally { delete process.env.TUSKA_TRUST_PROJECT_CONFIG }
  })

  it('passes a message to a run in progress, and refuses one once it has answered or when nothing runs', async () => {
    const cwd = await cloneRepo(root, 'agent-steer', `file://${origin}`)
    const req = { cwd, sessionId: '123e4567-e89b-42d3-a456-426614174999', resume: false, prompt: 'slow please' }
    const events: any[] = []
    let started!: () => void
    let exited!: () => void
    const working = new Promise<void>((r) => { started = r })
    const done = new Promise<void>((r) => { exited = r })
    const runner = new AgentRunner((_id, ev: any) => { events.push(ev); if (ev.type === 'tool_start') started(); if (ev.type === 'process_exit') exited() })
    expect(await runner.steer('agent-steer', req)).toBe(false)
    runner.send('agent-steer', req)
    await working
    expect(await runner.steer('agent-steer', { ...req, prompt: 'and this' })).toBe(true)
    await done
    expect(events.find((e) => e.type === 'text').text).toContain('Also heard: and this')
    expect(events.filter((e) => e.type === 'result')).toHaveLength(1)
    expect(await runner.steer('agent-steer', req)).toBe(false)
  })

  it('refuses a second prompt while one is running', async () => {
    const cwd = await cloneRepo(root, 'agent2', `file://${origin}`)
    const runner = new AgentRunner(() => {})
    const req = { cwd, sessionId: '123e4567-e89b-42d3-a456-426614174222', resume: false, prompt: 'slow please' }
    runner.send('agent2', req)
    expect(() => runner.send('agent2', req)).toThrow(/still working/)
    runner.killAll()
  })

  it('passes on the suggestion that follows a result, but not to a read-only session', async () => {
    const cwd = await cloneRepo(root, 'agent-sugg', `file://${origin}`)
    const req = { cwd, sessionId: '123e4567-e89b-42d3-a456-426614174777', resume: false, prompt: 'hi [suggest:run the tests]' }
    const events = await run('agent-sugg', req)
    expect(events.map((e: any) => e.type).slice(-3)).toEqual(['result', 'suggestion', 'process_exit'])
    expect(events).toContainEqual({ type: 'suggestion', text: 'run the tests' })
    const readOnly = await run('agent-sugg', { ...req, readOnly: true })
    expect(readOnly.map((e: any) => e.type)).not.toContain('suggestion')
  })

  it('takes the next prompt once the result is in, dropping the rest of the old run', async () => {
    const cwd = await cloneRepo(root, 'agent-linger', `file://${origin}`)
    const events: any[] = []
    let onEvent: (ev: any) => void = () => {}
    const next = (type: string) => new Promise<void>((resolve) => { onEvent = (ev) => { if (ev.type === type) resolve() } })
    const runner = new AgentRunner((_id, ev: any) => { events.push(ev); onEvent(ev) })
    const req = { cwd, sessionId: '123e4567-e89b-42d3-a456-426614174888', resume: false, prompt: 'hi [linger] [suggest:stale]' }
    const answered = next('result')
    runner.send('agent-linger', req)
    await answered
    events.length = 0
    const exited = next('process_exit')
    runner.send('agent-linger', { ...req, resume: true, prompt: 'again' })
    await exited
    await new Promise((r) => setTimeout(r, 500)) // time for anything late from the old run
    expect(events.filter((e) => e.type === 'process_exit')).toHaveLength(1)
    expect(events.filter((e) => e.type === 'result')).toHaveLength(1)
    expect(events.map((e) => e.type)).not.toContain('suggestion')
    expect(runner.runningIds()).toEqual([])
  })

  it('reports a missing executable instead of hanging', async () => {
    process.env.CLAUDE_BIN = '/nonexistent/claude'
    const cwd = await cloneRepo(root, 'agent3', `file://${origin}`)
    const events = await run('agent3', { cwd, sessionId: '123e4567-e89b-42d3-a456-426614174333', resume: false, prompt: 'x' })
    process.env.CLAUDE_BIN = FAKE_CLAUDE
    expect(events.at(-1)).toMatchObject({ type: 'process_exit', code: -1 })
  })
})

describe('state file', () => {
  it('saves atomically and loads back', () => {
    const f = path.join(tmpDir(), 'state.json')
    expect(loadState(f)).toBeNull()
    saveState(f, '{"a":1}')
    expect(loadState(f)).toBe('{"a":1}')
    expect(fs.existsSync(f + '.tmp')).toBe(false)
  })
  it('moves a corrupt file aside instead of deleting it', () => {
    const dir = tmpDir(); const f = path.join(dir, 'state.json')
    fs.writeFileSync(f, '{"trunc')
    expect(loadState(f)).toBeNull()
    expect(fs.readdirSync(dir).some((n) => n.includes('.corrupt-'))).toBe(true)
  })
})

describe('GitHub URL parsing (guards what reaches the gh CLI)', () => {
  it.each([
    ['https://github.com/neilccbrown/Strype.git', 'neilccbrown', 'Strype'],
    ['https://github.com/a/b/', 'a', 'b'],
    ['git@github.com:a/b.git', 'a', 'b'],
    ['ssh://git@github.com/a/b.git', 'a', 'b'],
  ])('parses %s', (url, owner, repo) => expect(parseGitHubRepo(url)).toEqual({ owner, repo }))
  it.each(['https://gitlab.com/a/b.git', 'https://github.com/a/b;rm -rf /', 'https://github.com/a/b/c', 'https://github.com/a', 'https://evil.com/github.com/a/b', 'https://github.com/a/$(id)', '', undefined])(
    'rejects %j', (url) => expect(parseGitHubRepo(url as string | undefined)).toBeUndefined())
})

describe('CI run classification (stuck runs are not "queued")', () => {
  const now = Date.parse('2026-12-02T12:00:00Z')
  const run = (created: string, name = 'CI') => ({ name, created_at: created, html_url: `https://x/${name}` })

  it('counts recent runs as live', () => {
    expect(classifyRuns([run('2026-12-02T11:00:00Z'), run('2026-12-01T13:00:00Z')], 'queued', now)).toMatchObject({ live: { length: 2 }, stale: [] })
  })
  it('reports runs older than a day as stale instead of counting them', () => {
    const r = classifyRuns([run('2026-08-06T21:25:34Z', 'Deploy to GitHub Pages'), run('2026-12-02T11:59:00Z')], 'queued', now)
    expect(r.live).toHaveLength(1)
    expect(r.stale).toEqual([{ name: 'Deploy to GitHub Pages', status: 'queued', createdAt: '2026-08-06T21:25:34Z', url: 'https://x/Deploy to GitHub Pages' }])
  })
  it('treats the 24 hour boundary as live up to, and stale after, exactly a day', () => {
    expect(classifyRuns([run('2026-12-01T12:00:00Z')], 'queued', now).live).toHaveLength(1)
    expect(classifyRuns([run('2026-12-01T11:59:59Z')], 'queued', now).stale).toHaveLength(1)
  })
  it('counts a run with an unreadable date rather than hiding it', () => {
    expect(classifyRuns([{ name: 'x', created_at: 'nonsense' }], 'in_progress', now)).toMatchObject({ live: { length: 1 }, stale: [] })
  })
  it('handles no runs', () => expect(classifyRuns([], 'queued', now)).toEqual({ live: [], stale: [] }))
})

describe('agent permission mode', () => {
  const run = (env?: Record<string, string>) => new Promise<any>((resolve) => {
    const saved = process.env.TUSKA_PERMISSION_MODE
    if (env) process.env.TUSKA_PERMISSION_MODE = env.TUSKA_PERMISSION_MODE
    else delete process.env.TUSKA_PERMISSION_MODE
    let init: any
    const runner = new AgentRunner((_i, ev: any) => {
      if (ev.type === 'session') init = ev
      if (ev.type === 'process_exit') { if (saved === undefined) delete process.env.TUSKA_PERMISSION_MODE; else process.env.TUSKA_PERMISSION_MODE = saved; resolve(init) }
    })
    runner.send('t', { cwd: origin, sessionId: '123e4567-e89b-42d3-a456-426614174000', resume: false, prompt: 'hi' })
  })

  it('defaults to auto mode', async () => {
    expect((await run()).permissionMode).toBe('auto')
  })
  it('can be switched back to the stricter mode with TUSKA_PERMISSION_MODE', async () => {
    expect((await run({ TUSKA_PERMISSION_MODE: 'acceptEdits' })).permissionMode).toBe('acceptEdits')
  })
  it('ignores unknown values, and never allows bypassPermissions', () => {
    for (const bad of ['bypassPermissions', 'yolo', '', '--dangerously-skip-permissions'])
      expect(permissionMode({ TUSKA_PERMISSION_MODE: bad })).toBe('auto')
    expect(permissionMode({})).toBe('auto')
  })
})

describe('push detection (remote_updated)', () => {
  const eventsFor = (prompt: string) => new Promise<any[]>((resolve) => {
    const evs: any[] = []
    cloneRepo(root, 'p' + Math.random().toString(36).slice(2, 8), `file://${origin}`).then((cwd) => {
      const runner = new AgentRunner((_i, ev: any) => { evs.push(ev); if (ev.type === 'process_exit') resolve(evs) })
      runner.send('t', { cwd, sessionId: '123e4567-e89b-42d3-a456-426614174000', resume: false, prompt })
    })
  })
  const kinds = (evs: any[]) => evs.map((e) => e.type)

  it('reports a push before the run ends', async () => {
    const evs = await eventsFor('please push it')
    expect(kinds(evs)).toContain('remote_updated')
    expect(kinds(evs).indexOf('remote_updated')).toBeLessThan(kinds(evs).indexOf('process_exit'))
  })
  it('does not report committing without pushing', async () => {
    expect(kinds(await eventsFor('just commit it'))).not.toContain('remote_updated')
  })
  it('says so when a newer prompt started before the push was noticed, so the late news is not taken for the new run', async () => {
    const cwd = await cloneRepo(root, 'late' + Math.random().toString(36).slice(2, 8), `file://${origin}`)
    const exits: Array<() => Promise<void>> = []
    const fake: any = { id: 'claude', label: 'fake', capabilities: {}, check: async () => ({ ok: true }), start: (_req: any, ctx: any) => { exits.push(() => ctx.exit(0, '')); return { interrupt() {} } } }
    const evs: any[] = []
    const runner = new AgentRunner((_id, ev: any) => evs.push(ev), undefined, { backends: { claude: fake } })
    runner.send('t', { cwd, sessionId: '123e4567-e89b-42d3-a456-426614174000', resume: false, prompt: 'push it' })
    await new Promise((r) => setTimeout(r, 500)) // let the run's "before" snapshot of the remote refs be taken
    fs.writeFileSync(path.join(cwd, 'late.txt'), 'x'); git(cwd, 'add -A'); git(cwd, 'commit -qm late')
    git(cwd, 'push -q origin HEAD:refs/heads/late-branch')
    const exited = exits[0]() // the run ends (and the slow remote check begins)...
    runner.send('t', { cwd, sessionId: '123e4567-e89b-42d3-a456-426614174000', resume: true, prompt: 'one more thing' }) // ...and the user sends another prompt meanwhile
    await exited
    expect(evs.find((e) => e.type === 'remote_updated')).toEqual({ type: 'remote_updated', superseded: true })
  })
  it('does not report a run that changes nothing', async () => {
    expect(kinds(await eventsFor('look around'))).not.toContain('remote_updated')
  })
  /** Reports from a run during which `act` does git things in the checkout. */
  const eventsDuring = async (act: (cwd: string, elsewhere: () => void) => void) => {
    const id = Math.random().toString(36).slice(2, 8)
    // A bare origin of its own: the shared one refuses pushes to the branch it has checked out.
    const bare = path.join(tmpDir(), 'bare.git')
    git(root, `clone -q --bare "${origin}" "${bare}"`)
    const cwd = await cloneRepo(root, 'during' + id, `file://${bare}`)
    const other = await cloneRepo(root, 'other' + id, `file://${bare}`)
    /** Someone else pushes to the branch the checkout is on. */
    const elsewhere = () => { git(other, 'pull -q --ff-only'); fs.writeFileSync(path.join(other, `${id}.txt`), 'x'); git(other, 'add -A'); git(other, 'commit -qm elsewhere'); git(other, 'push -q origin HEAD') }
    let exit = async () => {}
    const fake: any = { id: 'claude', label: 'fake', capabilities: {}, check: async () => ({ ok: true }), start: (_req: any, ctx: any) => { exit = () => ctx.exit(0, ''); return { interrupt() {} } } }
    const evs: any[] = []
    const runner = new AgentRunner((_id, ev: any) => evs.push(ev), undefined, { backends: { claude: fake } })
    runner.send('t', { cwd, sessionId: '123e4567-e89b-42d3-a456-426614174000', resume: false, prompt: 'go' })
    await new Promise((r) => setTimeout(r, 500)) // let the run's "before" snapshot be taken
    act(cwd, elsewhere)
    await exit()
    return kinds(evs)
  }

  it('does not take a pull that brings in new commits for a push', async () => {
    expect(await eventsDuring((cwd, elsewhere) => { elsewhere(); git(cwd, 'pull -q --ff-only') })).not.toContain('remote_updated')
  })
  it('does not take a fetch for a push', async () => {
    expect(await eventsDuring((cwd, elsewhere) => { elsewhere(); git(cwd, 'fetch -q') })).not.toContain('remote_updated')
  })
  it('still reports a push when a later fetch moves the same branch on', async () => {
    const evs = await eventsDuring((cwd, elsewhere) => {
      fs.writeFileSync(path.join(cwd, 'mine.txt'), 'x'); git(cwd, 'add -A'); git(cwd, 'commit -qm mine'); git(cwd, 'push -q origin HEAD')
      elsewhere()
      git(cwd, 'fetch -q')
    })
    expect(evs).toContain('remote_updated')
  })
  it('records pushes only: not commits', async () => {
    const dest = await cloneRepo(root, 'snap1', `file://${origin}`)
    expect(await pushSnapshot(dest)).toEqual([])
    fs.writeFileSync(path.join(dest, 'a.txt'), 'a'); git(dest, 'add -A'); git(dest, 'commit -qm a')
    expect(await pushSnapshot(dest)).toEqual([])
    git(dest, 'push -q origin HEAD:refs/heads/snap-branch')
    expect(await pushSnapshot(dest)).toHaveLength(1)
  })
  it('gives null (unknown) rather than throwing for a non-repository', async () => {
    expect(await pushSnapshot(tmpDir())).toBeNull()
  })
})

describe('sessionExists', () => {
  it('finds a saved Claude session under any project folder of the config directory', () => {
    const cfg = tmpDir('tuska-claude-cfg-')
    fs.mkdirSync(path.join(cfg, 'projects', '-some-checkout'), { recursive: true })
    fs.writeFileSync(path.join(cfg, 'projects', '-some-checkout', 'abc-123.jsonl'), '{}\n')
    expect(sessionExists('abc-123', { CLAUDE_CONFIG_DIR: cfg })).toBe(true)
    expect(sessionExists('other', { CLAUDE_CONFIG_DIR: cfg })).toBe(false)
    expect(sessionExists('abc-123', { CLAUDE_CONFIG_DIR: path.join(cfg, 'missing') })).toBe(false)
  })
})

describe('issue trackers', () => {
  const fake: IssueTracker = {
    id: 'fake',
    name: 'Fake',
    supports: (u) => u.startsWith('https://fake.example/'),
    list: async (q) => ({ tracker: 'fake', trackerName: 'Fake', project: JSON.stringify(q), issues: [], hasMore: false }),
  }
  it('builds a GitHub search limited to issues of one repository', () => {
    expect(githubSearchQuery('o', 'r', 'open', '')).toBe('repo:o/r is:issue is:open')
    expect(githubSearchQuery('o', 'r', 'all', 'crash on save')).toBe('repo:o/r is:issue crash on save')
  })
  it('does not let typed qualifiers escape the repository or the issues-only filter', () => {
    expect(githubSearchQuery('o', 'r', 'closed', 'repo:evil/x is:pr crash org:big')).toBe('repo:o/r is:issue is:closed crash')
  })
  it('maps GitHub results to tracker-neutral issues and skips malformed ones', () => {
    const issues = mapGitHubIssues({ items: [
      { number: 5, title: 'Bug', html_url: 'https://github.com/o/r/issues/5', state: 'closed', labels: [{ name: 'bug', color: 'd73a4a' }, null], user: { login: 'ann' }, updated_at: '2026-01-02T00:00:00Z', comments: 3 },
      { title: 'no number' },
    ] })
    expect(issues).toEqual([{ id: '5', key: '#5', title: 'Bug', url: 'https://github.com/o/r/issues/5', state: 'closed', labels: [{ name: 'bug', color: 'd73a4a' }], author: 'ann', updatedAt: '2026-01-02T00:00:00Z', comments: 3 }])
    expect(() => mapGitHubIssues({})).toThrow('Unexpected response')
  })
  it('routes to the first tracker that supports the URL, with defaults applied', async () => {
    const r = await listIssues({ repoUrl: ' https://fake.example/a/b ' }, [fake])
    expect(r.tracker).toBe('fake')
    expect(JSON.parse(r.project)).toEqual({ repoUrl: 'https://fake.example/a/b', state: 'open', page: 1, search: '' })
  })
  it('says so when no tracker supports the repository', async () => {
    await expect(listIssues({ repoUrl: 'file:///tmp/x' }, [fake])).rejects.toThrow('not supported')
  })
  it('rejects hostile or malformed requests', async () => {
    for (const bad of [null, {}, { repoUrl: 5 }, { repoUrl: 'https://fake.example/a', state: 'x' }, { repoUrl: 'https://fake.example/a', page: 0 }, { repoUrl: 'https://fake.example/a', page: '2' }, { repoUrl: 'https://fake.example/a', page: 1000 }, { repoUrl: 'https://fake.example/a', search: {} }]) {
      await expect(listIssues(bad, [fake])).rejects.toThrow()
    }
  })
  it('caps the search text length', async () => {
    const r = await listIssues({ repoUrl: 'https://fake.example/a', search: 'x'.repeat(1000) }, [fake])
    expect(JSON.parse(r.project).search).toHaveLength(256)
  })
})

describe('updateSelf (dogfood)', () => {
  const commit = (repo: string, file: string, text: string) => { fs.writeFileSync(path.join(repo, file), text); git(repo, 'add -A'); git(repo, `commit -qm ${file}`) }
  const clone = () => { const d = path.join(tmpDir('tuska-self-'), 'self'); git(origin, `clone -q ${origin} ${d}`); return d }

  it('fast-forwards to the upstream and reports both commits', async () => {
    const self = clone()
    commit(origin, 'a.txt', 'a')
    const r = await updateSelf(self)
    expect(r.updated).toBe(true)
    expect(r.needsInstall).toBe(false) // no dependency files changed
    expect(r.before).not.toBe(r.after)
    expect(fs.readFileSync(path.join(self, 'a.txt'), 'utf8')).toBe('a')
  })

  it('reports no change when already current', async () => {
    const r = await updateSelf(clone())
    expect(r.updated).toBe(false)
    expect(r.before).toBe(r.after)
  })

  it('refuses to merge a diverged history and leaves the local commit alone', async () => {
    const self = clone()
    commit(origin, 'up.txt', 'u')
    commit(self, 'mine.txt', 'm')
    const mine = git(self, 'rev-parse HEAD').toString().trim()
    await expect(updateSelf(self)).rejects.toThrow(/git pull --ff-only failed/)
    expect(git(self, 'rev-parse HEAD').toString().trim()).toBe(mine)
  })

  it('flags a reinstall only when package.json or the lockfile changed, and never runs it itself', async () => {
    const self = clone()
    commit(origin, 'package.json', JSON.stringify({ name: 'x', version: '1.0.0', private: true }))
    commit(origin, 'package-lock.json', JSON.stringify({ name: 'x', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'x', version: '1.0.0' } } }))
    expect((await updateSelf(self)).needsInstall).toBe(true)
    expect(fs.existsSync(path.join(self, 'node_modules'))).toBe(false) // npm ci would have created it: the supervisor does that
    commit(origin, 'other.txt', 'o')
    expect((await updateSelf(self)).needsInstall).toBe(false) // a later pull of unrelated files
    commit(origin, 'package-lock.json', JSON.stringify({ name: 'x', version: '1.0.1', lockfileVersion: 3, requires: true, packages: { '': { name: 'x', version: '1.0.1' } } }))
    expect((await updateSelf(self)).needsInstall).toBe(true) // the lockfile alone is enough
  })

  it('asks for a restart by touching the file, and refuses without a supervisor', () => {
    const file = path.join(tmpDir(), 'restart')
    requestRestart(file)
    expect(fs.existsSync(file)).toBe(true)
    expect(() => requestRestart(undefined)).toThrow(/npm run dogfood/)
  })

  it('marks the restart file when dependencies must be reinstalled first', () => {
    const file = path.join(tmpDir(), 'restart')
    requestRestart(file, true)
    expect(fs.readFileSync(file, 'utf8')).toBe(INSTALL_MARKER)
    requestRestart(file) // a plain restart overwrites the marker
    expect(fs.readFileSync(file, 'utf8')).not.toBe(INSTALL_MARKER)
  })
})

describe('sumNumstat', () => {
  it('sums added and removed lines, ignoring binary files', async () => {
    const { sumNumstat } = await import('../../electron/agent')
    expect(sumNumstat('3\t1\ta.ts\n10\t0\tb.ts\n-\t-\timg.png\n')).toEqual({ added: 13, removed: 1 })
    expect(sumNumstat('')).toEqual({ added: 0, removed: 0 })
  })
})
