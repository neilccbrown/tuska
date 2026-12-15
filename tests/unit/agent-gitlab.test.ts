import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../electron/agent', () => ({ resolveBinary: () => undefined }))
const auth = vi.hoisted(() => ({ token: 'tok-1' as string | undefined, refreshed: 'tok-2' as string | undefined }))
vi.mock('../../electron/gitlabAuth', () => ({
  authGeneration: () => 0,
  gitlabToken: async () => auth.token,
  gitlabTokenRejected: async () => auth.refreshed,
}))

import { agentGitLabGet, checkGitLabPath, gitlabNote, gitlabReposOf, GITLAB_TOOL_NAME, remoteUrls } from '../../electron/agentGitLab'
import { APPROVAL_SERVER, ApprovalBroker, GITLAB_TOOL } from '../../electron/approvals'
import type { Remote } from '../../electron/detect'
import { makeRepo, tmpDir } from './helpers'

const repo: Remote = { base: 'https://gl.example', host: 'gl.example', path: 'grp/sub/proj' }
const upstream: Remote = { base: 'https://gl.example', host: 'gl.example', path: 'other/proj' }
const P = 'projects/grp%2Fsub%2Fproj'
const ok = (input: string, repos = [repo]) => {
  const c = checkGitLabPath(repos, input)
  if (!c.ok) throw new Error(c.error)
  return c
}
const refused = (input: unknown, repos = [repo]) => {
  const c = checkGitLabPath(repos, input)
  expect(c.ok).toBe(false)
  return (c as { error: string }).error
}

describe('which GitLab paths the agent may read', () => {
  it('allows the parts of the task\'s own project a person debugging would look at, in canonical form', () => {
    expect(ok(`${P}/jobs/123/trace`)).toMatchObject({ endpoint: `${P}/jobs/123/trace`, tail: true })
    expect(ok(`/api/v4/${P}/pipelines?ref=main&per_page=5`).endpoint).toBe(`${P}/pipelines?ref=main&per_page=5`)
    expect(ok(`${P}/issues/7`).tail).toBe(false)
    for (const part of ['merge_requests/1/notes', 'commits/abc', 'repository/files/src%2Fa.ts/raw?ref=main', 'issues_statistics', 'pipelines/9/jobs']) expect(ok(`${P}/${part}`).repo).toBe(repo)
  })
  it('matches the project path case-insensitively and takes either remote', () => {
    expect(ok('projects/GRP%2FSUB%2FProj/jobs/1').endpoint).toBe(`${P}/jobs/1`)
    expect(ok('projects/other%2Fproj/pipelines', [repo, upstream]).repo).toBe(upstream)
  })
  it('refuses other projects, numeric ids, and anything not under projects/', () => {
    expect(refused('projects/someone%2Felse/jobs/1')).toMatch(/own project/)
    expect(refused('projects/42/jobs/1')).toMatch(/own project/)
    expect(refused('user')).toMatch(/projects\//)
    expect(refused('groups/grp/projects')).toMatch(/projects\//)
    expect(refused(`${P}`)).toMatch(/projects\//) // the bare project, which can carry tokens on some versions
  })
  it('refuses the parts that hold secrets, even when nested', () => {
    for (const bad of ['variables', 'pipelines/1/variables', 'runners', 'hooks', 'access_tokens', 'deploy_tokens', 'secure_files', 'members', 'settings', 'jobs/1/../../variables'])
      refused(`${P}/${bad}`)
    expect(refused(`${P}/pipelines/1/variables`)).toMatch(/cannot be read/)
  })
  it('refuses path tricks: dot segments, encoded dots, backslashes, fragments, control characters, long input', () => {
    refused(`${P}/jobs/%2e%2e/%2e%2e/user`)
    refused(`${P}/jobs/..%2fvariables`)
    refused(`${P}\\jobs`)
    refused(`${P}/jobs#x`)
    refused(`${P}/jobs/1\n/trace`)
    refused(`${P}/jobs/${'a'.repeat(3000)}`)
    refused(`${P}/jobs/%E0%A4%A`) // bad percent-encoding
    refused(undefined)
    refused('')
  })
  it('cannot be steered to another host: only the project\'s own base is ever used', () => {
    expect(refused('https://evil.example/api/v4/projects/grp%2Fsub%2Fproj/jobs/1')).toBeTruthy()
    expect(ok(`${P}/jobs/1`).repo.base).toBe('https://gl.example')
  })
})

/** Answers a fetch with a fixed response and records what was asked, and with which authorization. */
function fetching(...replies: Array<{ status?: number; type?: string; body: string }>) {
  const calls: Array<{ url: string; authorization?: string; accept?: string }> = []
  const real = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
    if (!String(url).startsWith('https://gl.example')) return real(url, init) // the MCP client talks to the broker over real HTTP
    calls.push({ url: String(url), authorization: init?.headers?.authorization, accept: init?.headers?.accept })
    const r = replies[Math.min(calls.length - 1, replies.length - 1)]
    return new Response(r.body, { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'text/plain' } })
  }))
  return calls
}

describe('reading from GitLab for the agent', () => {
  beforeEach(() => { auth.token = 'tok-1'; auth.refreshed = 'tok-2' })
  afterEach(() => vi.unstubAllGlobals())

  it('fetches with the user\'s sign-in, as text, from the project\'s own host', async () => {
    const calls = fetching({ body: 'Running with gitlab-runner\nERROR: job failed' })
    const r = await agentGitLabGet([repo], `${P}/jobs/5/trace`)
    expect(r).toEqual({ text: 'Running with gitlab-runner\nERROR: job failed', isError: false })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(`https://gl.example/api/v4/${P}/jobs/5/trace`)
    expect(calls[0].authorization).toBe('Bearer tok-1')
    expect(calls[0].accept).toContain('text/plain')
  })
  it('refreshes the sign-in once when GitLab turns it down, and retries', async () => {
    const calls = fetching({ status: 401, type: 'application/json', body: '{"message":"401 Unauthorized"}' }, { body: 'fine' })
    expect(await agentGitLabGet([repo], `${P}/jobs/5/trace`)).toEqual({ text: 'fine', isError: false })
    expect(calls.map((c) => c.authorization)).toEqual(['Bearer tok-1', 'Bearer tok-2'])
  })
  it('without a sign-in it asks anonymously and, if refused, says how to sign in', async () => {
    auth.token = undefined
    const calls = fetching({ status: 404, type: 'application/json', body: '{"message":"404 Project Not Found"}' })
    const r = await agentGitLabGet([repo], `${P}/jobs/5/trace`)
    expect(calls[0].authorization).toBeUndefined()
    expect(r.isError).toBe(true)
    expect(r.text).toContain('404 Project Not Found')
    expect(r.text).toContain('not signed in to https://gl.example')
  })
  it('reports a refusal while signed in as it is, without suggesting signing in', async () => {
    fetching({ status: 403, type: 'application/json', body: '{"message":"403 Forbidden"}' })
    const r = await agentGitLabGet([repo], `${P}/jobs/5/trace`)
    expect(r).toEqual({ text: '403 Forbidden', isError: true })
  })
  it('keeps the end of a long log, which is where a failure is, and the start of anything else', async () => {
    const log = `${'x'.repeat(70_000)}THE END`
    fetching({ body: log })
    const tail = await agentGitLabGet([repo], `${P}/jobs/5/trace`)
    expect(tail.text.endsWith('THE END')).toBe(true)
    expect(tail.text).toContain('end of the log')
    expect(tail.text.length).toBeLessThan(61_000)
    fetching({ type: 'application/json', body: `[${'1,'.repeat(40_000)}1]` })
    const head = await agentGitLabGet([repo], `${P}/issues`)
    expect(head.text.startsWith('[1,1')).toBe(true)
    expect(head.text).toContain('left out')
  })
  it('does not return binary answers, and does not fetch refused paths at all', async () => {
    const calls = fetching({ type: 'application/zip', body: 'PK' })
    expect(await agentGitLabGet([repo], `${P}/jobs/5/trace`)).toMatchObject({ isError: true, text: expect.stringContaining('not text') })
    calls.length = 0
    expect((await agentGitLabGet([repo], `${P}/variables`)).isError).toBe(true)
    expect(calls).toHaveLength(0)
  })
  it('turns a network failure into an error the agent can read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('getaddrinfo ENOTFOUND') }))
    expect(await agentGitLabGet([repo], `${P}/jobs/5/trace`)).toEqual({ text: 'Could not reach GitLab: getaddrinfo ENOTFOUND', isError: true })
  })
})

describe('which projects a checkout gives the agent', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd })
  it('takes origin and upstream, leaves GitHub out, and has nothing for a checkout with no remote', () => {
    const dir = makeRepo()
    expect(gitlabReposOf(dir)).toEqual([])
    git(dir, 'remote', 'add', 'origin', 'git@gl.example:grp/sub/proj.git')
    git(dir, 'remote', 'add', 'upstream', 'https://github.com/a/b.git')
    expect(gitlabReposOf(dir)).toEqual([{ base: 'https://gl.example', host: 'gl.example', path: 'grp/sub/proj' }])
    git(dir, 'remote', 'set-url', 'upstream', 'https://gl.example/other/proj.git')
    expect(gitlabReposOf(dir).map((r) => r.path)).toEqual(['grp/sub/proj', 'other/proj'])
  })
  it('reads the remotes without running git, including from a linked worktree', () => {
    const dir = makeRepo()
    git(dir, 'remote', 'add', 'origin', 'https://gl.example/grp/sub/proj.git')
    git(dir, 'remote', 'add', 'mirror', 'https://elsewhere.example/a/b.git')
    expect(remoteUrls(dir)).toEqual({ origin: 'https://gl.example/grp/sub/proj.git', mirror: 'https://elsewhere.example/a/b.git' })
    const tree = path.join(tmpDir('tuska-wt-'), 'wt')
    git(dir, 'worktree', 'add', '-q', '-b', 'side', tree)
    expect(remoteUrls(tree).origin).toBe('https://gl.example/grp/sub/proj.git')
    expect(remoteUrls(path.join(tree, 'nowhere'))).toEqual({})
  })
  it('tells the agent about the tool only when it has it, and not to ask for glab or a token', () => {
    expect(gitlabNote([])).toBe('')
    const note = gitlabNote([repo])
    expect(note).toContain(GITLAB_TOOL_NAME)
    expect(note).toContain('projects/grp%2Fsub%2Fproj/jobs/123/trace')
    expect(note).toMatch(/neither `glab` nor a token/)
  })
})

describe('the tool on the app\'s MCP server (over real HTTP, as Claude uses it)', () => {
  const broker = new ApprovalBroker(() => {})
  afterAll(() => broker.stop())
  afterEach(() => vi.unstubAllGlobals())

  async function connect(repos: Remote[]) {
    if (!broker.ready) await broker.start()
    const run = broker.beginRun('t', [], repos)
    const file = run.args[run.args.indexOf('--mcp-config') + 1]
    const server = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers[APPROVAL_SERVER]
    const token = /^Bearer (.+)$/.exec(server.headers.Authorization)![1]
    const client = new Client({ name: 't', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
    return { run, client }
  }

  it('is offered, and allowed without asking, only for a task with a GitLab project', async () => {
    const without = await connect([])
    expect((await without.client.listTools()).tools.map((t) => t.name)).toEqual(['approve', 'show_diff'])
    expect(without.run.args.filter((a) => a === '--allowedTools')).toHaveLength(1) // show_diff only
    const withRepo = await connect([repo])
    expect((await withRepo.client.listTools()).tools.map((t) => t.name).sort()).toEqual([GITLAB_TOOL_NAME, 'approve', 'show_diff'].sort())
    expect(withRepo.run.args.slice(-2)).toEqual(['--allowedTools', GITLAB_TOOL])
    expect(GITLAB_TOOL).toBe('mcp__tuska__gitlab_get')
    without.run.end(); withRepo.run.end()
  })

  it('returns the log, and an error result for a path it refuses; the token is never in what the agent sees', async () => {
    auth.token = 'secret-token'
    fetching({ body: 'job output' })
    const { client, run } = await connect([repo])
    const good: any = await client.callTool({ name: GITLAB_TOOL_NAME, arguments: { path: `${P}/jobs/5/trace` } })
    expect(good.content[0].text).toBe('job output')
    expect(good.isError).toBeUndefined()
    const bad: any = await client.callTool({ name: GITLAB_TOOL_NAME, arguments: { path: `${P}/variables` } })
    expect(bad.isError).toBe(true)
    expect(JSON.stringify([good, bad, run.args])).not.toContain('secret-token')
    run.end()
  })
})
