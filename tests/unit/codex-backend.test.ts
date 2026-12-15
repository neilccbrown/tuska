import { ApprovalBroker } from '../../electron/approvals'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { AgentRunner, cloneRepo, validateSend } from '../../electron/agent'
import type { AgentEvent } from '../../electron/agentEvents'
import {
  CODEX_MISSING, CodexBackend, codexArgs, codexEnv, codexSandbox, newCodexState, resolveCodex, translateCodexEvent, unwrapShell,
} from '../../electron/backends/codex'
import { scriptBin } from '../scriptBin'
import { makeRepo, tmpDir } from './helpers'

const FAKE_CODEX = scriptBin(path.resolve('tests/fixtures/fake-codex.mjs'))
const THREAD = '01a24533-14a7-78a3-8c62-66b5ffd465b1'
// The backend reads the account's limits from Codex's session files: keep it away from the real ones.
process.env.CODEX_HOME = tmpDir('tuska-codex-home-')

describe('unwrapShell', () => {
  it.each([
    ["/bin/zsh -lc 'cat a.txt'", 'cat a.txt'],
    ["/bin/bash -lc 'git status && ls'", 'git status && ls'],
    ['bash -lc "printf \\"x\\" > a"', 'printf "x" > a'],
    ['sh -lc \'echo it\'s\'', "echo it's"],
    ['npm test', 'npm test'],
  ])('%s', (input, shown) => expect(unwrapShell(input)).toBe(shown))
})

describe('translateCodexEvent', () => {
  const tr = (ev: any, state = newCodexState(0)) => ({ out: translateCodexEvent(ev, state, '/c'), state })

  it('reports the thread id as the session’s own id', () => {
    expect(tr({ type: 'thread.started', thread_id: THREAD }).out).toEqual([{ type: 'session', model: '', cwd: '/c', toolCount: 0, sessionId: THREAD }])
  })
  it('turns a command into a tool call, announced when it starts and ended when it completes', () => {
    const state = newCodexState(0)
    const cmd = { id: 'item_0', type: 'command_execution', command: "/bin/zsh -lc 'ls'" }
    expect(translateCodexEvent({ type: 'item.started', item: { ...cmd, status: 'in_progress', exit_code: null } }, state)).toEqual([{ type: 'tool_start', id: 'item_0', name: 'Bash', input: { command: 'ls' } }])
    expect(translateCodexEvent({ type: 'item.completed', item: { ...cmd, aggregated_output: 'a\n', exit_code: 0, status: 'completed' } }, state)).toEqual([{ type: 'tool_end', id: 'item_0', ok: true, output: 'a\n' }])
  })
  it('announces a tool call that only arrives as completed, and marks a non-zero exit as failed', () => {
    const out = tr({ type: 'item.completed', item: { id: 'i', type: 'command_execution', command: 'false', aggregated_output: 'boom', exit_code: 1, status: 'failed' } }).out
    expect(out).toEqual([{ type: 'tool_start', id: 'i', name: 'Bash', input: { command: 'false' } }, { type: 'tool_end', id: 'i', ok: false, output: 'boom' }])
  })
  it('turns messages and reasoning into text and thinking, skipping empty ones', () => {
    expect(tr({ type: 'item.completed', item: { id: 'a', type: 'agent_message', text: 'hi' } }).out).toEqual([{ type: 'text', text: 'hi' }])
    expect(tr({ type: 'item.completed', item: { id: 'a', type: 'agent_message', text: ' ' } }).out).toEqual([])
    expect(tr({ type: 'item.completed', item: { id: 'r', type: 'reasoning', text: 'hm' } }).out).toEqual([{ type: 'thinking', text: 'hm' }])
  })
  it('names the other kinds of tool call as Claude’s are named', () => {
    const names = (item: any) => (tr({ type: 'item.completed', item }).out[0] as { name: string; input: unknown })
    expect(names({ id: 'f', type: 'file_change', changes: [{ path: 'a.ts', kind: 'update' }], status: 'completed' })).toMatchObject({ name: 'Edit', input: { file_path: 'a.ts' } })
    expect(names({ id: 'w', type: 'web_search', query: 'x' })).toMatchObject({ name: 'WebSearch', input: { query: 'x' } })
    expect(names({ id: 'm', type: 'mcp_tool_call', server: 'srv', tool: 't', arguments: { q: 1 }, status: 'completed' })).toMatchObject({ name: 'srv__t', input: { q: 1 } })
  })
  it('ignores items and events it has no use for', () => {
    for (const ev of [{ type: 'turn.started' }, { type: 'item.completed', item: { id: 't', type: 'todo_list', items: [] } }, { type: 'whatever' }, null, undefined])
      expect(tr(ev).out).toEqual([])
  })
  it('ends a turn with a result: tokens split into fresh and cached input, and the run’s duration', () => {
    const state = newCodexState(Date.now() - 1000)
    const [r] = translateCodexEvent({ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 20 } }, state) as any[]
    expect(r).toMatchObject({ type: 'result', ok: true, turns: 1, tokens: { input: 400, output: 20, cacheRead: 600, cacheWrite: 0 }, denials: [] })
    expect(r.durationMs).toBeGreaterThanOrEqual(900)
    expect(state.resultSent).toBe(true)
  })
  it('reports a failed turn with its error, advising sign-in when that is the cause', () => {
    expect(tr({ type: 'turn.failed', error: { message: 'The model is unavailable' } }).out[0]).toMatchObject({ type: 'result', ok: false, error: 'The model is unavailable' })
    expect((tr({ type: 'turn.failed', error: { message: '401 Unauthorized' } }).out[0] as any).error).toMatch(/^OpenAI Codex is not signed in\. Run `codex login`/)
  })
  it('keeps error events (also sent for retries) only to explain a run that ends badly', () => {
    const { out, state } = tr({ type: 'error', message: 'Reconnecting... 1/5' })
    expect(out).toEqual([])
    expect(state.lastError).toBe('Reconnecting... 1/5')
    expect(translateCodexEvent({ type: 'turn.failed', error: {} }, state)[0]).toMatchObject({ error: 'Reconnecting... 1/5' })
  })
})

describe('how codex is started', () => {
  const req = (over: Record<string, unknown> = {}) => ({ cwd: '/work/c', sessionId: THREAD, resume: false, prompt: 'p', ...over }) as any
  const config = (args: string[]) => Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === '-c' ? [[a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]] : [])))

  it('starts a new conversation in the checkout, reading the prompt from stdin', () => {
    const a = codexArgs(req(), {})
    expect(a.slice(0, 4)).toEqual(['exec', '--json', '-C', '/work/c'])
    expect(a.at(-1)).toBe('-')
    expect(a).not.toContain('resume')
    expect(a).not.toContain('p') // the prompt itself never goes on the command line
  })
  it('attaches images with --image, ahead of the config flags so the closing - is never read as a file', () => {
    const images = [{ mediaType: 'image/png', data: 'QQ==', path: '/work/c/.tuska-attachments/a.png', name: 'a.png' }, { mediaType: 'image/gif', data: 'QQ==', path: '/work/c/.tuska-attachments/b.gif', name: 'b.gif' }]
    for (const resume of [false, true]) {
      const a = codexArgs(req({ resume, images }), {})
      expect(a.filter((x, i) => a[i - 1] === '--image')).toEqual(['/work/c/.tuska-attachments/a.png', '/work/c/.tuska-attachments/b.gif'])
      expect(a[a.lastIndexOf('--image') + 2]).toBe('-c') // another flag follows the last image
      expect(a.at(-1)).toBe('-')
    }
    expect(codexArgs(req(), {})).not.toContain('--image')
  })
  it('continues a conversation by its thread id', () => {
    const a = codexArgs(req({ resume: true }), {})
    expect(a.slice(0, 3)).toEqual(['exec', 'resume', '--json'])
    expect(a.slice(-2)).toEqual([THREAD, '-'])
    expect(a).not.toContain('-C') // `resume` has no -C: it runs where it is started
  })
  it('lets commands write inside the checkout and its .git and use the network, and never waits to ask', () => {
    const c = config(codexArgs(req(), {}))
    expect(c.sandbox_mode).toBe('"workspace-write"')
    expect(c.approval_policy).toBe('"never"')
    expect(c['sandbox_workspace_write.writable_roots']).toBe(JSON.stringify([path.join('/work/c', '.git')]))
    expect(c['sandbox_workspace_write.network_access']).toBe('true')
  })
  it('puts the app’s instructions, the dev-server note and the user’s own in the developer instructions', () => {
    const c = config(codexArgs(req({ extraInstructions: 'be "brief"\nplease', devPort: 5413 }), {}))
    const text = JSON.parse(c.developer_instructions)
    expect(text).toContain('<task-meta>')
    expect(text).toContain('be "brief"\nplease')
    expect(text).toContain('5413')
  })
  it('offers the app’s MCP server only when given one, naming the variable that holds its token, never the token', () => {
    expect(config(codexArgs(req(), {}))).not.toHaveProperty('mcp_servers.tuska')
    const c = config(codexArgs(req(), {}, { url: 'http://127.0.0.1:9/mcp', tokenEnv: 'TUSKA_UI_TOKEN' }))
    expect(c['mcp_servers.tuska']).toBe('{url="http://127.0.0.1:9/mcp",bearer_token_env_var="TUSKA_UI_TOKEN",default_tools_approval_mode="approve"}')
  })
  it('passes a model only if one was asked for', () => {
    expect(config(codexArgs(req(), {}))).not.toHaveProperty('model')
    expect(config(codexArgs(req({ model: 'gpt-5' }), {})).model).toBe('"gpt-5"')
  })
  it('can be given a stricter or no sandbox with TUSKA_CODEX_SANDBOX, and ignores anything else', () => {
    expect(codexSandbox({ TUSKA_CODEX_SANDBOX: 'read-only' })).toBe('read-only')
    expect(codexSandbox({ TUSKA_CODEX_SANDBOX: 'danger-full-access' })).toBe('danger-full-access')
    for (const bad of ['', 'yolo', '--dangerously-bypass-approvals-and-sandbox']) expect(codexSandbox({ TUSKA_CODEX_SANDBOX: bad })).toBe('workspace-write')
    const c = config(codexArgs(req(), { TUSKA_CODEX_SANDBOX: 'read-only' }))
    expect(c.sandbox_mode).toBe('"read-only"')
    expect(c).not.toHaveProperty('sandbox_workspace_write.writable_roots')
  })
})

describe('codexEnv', () => {
  it('passes Codex’s sign-in variables and the dev-server port, but no other agent’s or service’s credentials', () => {
    const e = codexEnv(5415, undefined, { PATH: '/bin', HOME: '/h', OPENAI_API_KEY: 'o', CODEX_HOME: '/c', ANTHROPIC_API_KEY: 'a', GITHUB_TOKEN: 'g', AWS_SECRET_ACCESS_KEY: 's', NPM_TOKEN: 'n' })
    expect(e).toEqual({ PATH: '/bin', HOME: '/h', OPENAI_API_KEY: 'o', CODEX_HOME: '/c', PORT: '5415', TUSKA_PORT: '5415' })
  })
})

describe('finding the Codex CLI', () => {
  it('prefers CODEX_BIN, then a `codex` on the PATH (or in the usual install folders)', () => {
    expect(resolveCodex({ CODEX_BIN: '/custom/codex' })).toBe('/custom/codex')
    const dir = tmpDir('tuska-codex-bin-')
    const exe = path.join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex')
    fs.writeFileSync(exe, '#!/bin/sh\n', { mode: 0o755 })
    const saved = process.env.PATH
    try {
      process.env.PATH = dir
      expect(resolveCodex({})).toBe(exe)
    } finally { process.env.PATH = saved; fs.rmSync(dir, { recursive: true, force: true }) }
  })
  it('says where to get it, with the link', () => {
    expect(CODEX_MISSING).toContain('https://developers.openai.com/codex/cli')
    expect(CODEX_MISSING).toContain('CODEX_BIN')
  })
})

describe('CodexBackend (with the fake codex)', () => {
  let origin: string, root: string, cwd: string
  const saved = process.env.CODEX_BIN
  beforeAll(async () => {
    origin = makeRepo(); root = tmpDir('tuska-codex-'); process.env.CODEX_BIN = FAKE_CODEX
    cwd = await cloneRepo(root, 'cx', `file://${origin}`)
  })
  afterEach(() => { process.env.CODEX_BIN = FAKE_CODEX; delete process.env.CODEX_FAKE_LOGGED_OUT })
  afterAll(() => {
    if (saved === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = saved
    fs.rmSync(origin, { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true })
  })

  const run = (prompt: string, over: Record<string, unknown> = {}) => new Promise<{ events: AgentEvent[]; code: number | null; stderr: string }>((resolve) => {
    const events: AgentEvent[] = []
    new CodexBackend().start({ cwd, sessionId: THREAD, resume: false, prompt, ...over } as any, { taskId: 't', emit: (e) => events.push(e), exit: (code, stderr) => resolve({ events, code, stderr }) })
  })
  const reply = (events: AgentEvent[]) => (events.find((e) => e.type === 'text') as { text: string }).text

  it('runs a prompt and reports the session, the command, the reply and the result', async () => {
    const { events, code } = await run('hello there')
    expect(code).toBe(0)
    expect(events.map((e) => e.type)).toEqual(['session', 'tool_start', 'tool_end', 'text', 'result'])
    expect(events[0]).toMatchObject({ type: 'session', sessionId: THREAD, cwd })
    expect(events[1]).toMatchObject({ name: 'Bash', input: { command: 'cat a.txt' } })
    expect(events[2]).toMatchObject({ ok: true, output: 'hello\n' })
    expect(reply(events)).toContain('Session was new. The request was: hello there')
    expect(events.at(-1)).toMatchObject({ ok: true, tokens: { input: 400, cacheRead: 600, output: 20 } })
  })
  it('lets the agent open the diff through a token that can do nothing else', async () => {
    const broker = new ApprovalBroker(() => {}, (taskId, action) => ui.push([taskId, action]))
    const ui: [string, string][] = []
    await broker.start()
    try {
      const events: AgentEvent[] = []
      const r = await new Promise<string>((resolve) => new CodexBackend().start({ cwd, sessionId: THREAD, resume: false, prompt: 'show-diff' } as any, { taskId: 'tx', broker, emit: (e) => events.push(e), exit: () => resolve(reply(events)) }))
      expect(r).toContain('Show diff: tools=show_diff result=The diff is now open')
      expect(r).toContain('tokenOnCommandLine=false')
      expect(ui).toEqual([['tx', 'show_diff']])
    } finally { broker.stop() }
  })
  it('starts a new thread in the checkout, then resumes it by id, with the sandbox settings both times', async () => {
    const first = reply((await run('which args')).events)
    expect(first).toContain('Command: exec --json -C')
    expect(first).toContain(`C flag: ${cwd}`)
    expect(first).toContain('sandbox_mode: "workspace-write"')
    expect(first).toContain('approval_policy: "never"')
    expect(first).toContain(`sandbox_workspace_write.writable_roots: ${JSON.stringify([path.join(cwd, '.git')])}`)
    expect(first).toContain('Instructions mention task-meta: true')
    const second = reply((await run('which args', { resume: true })).events)
    expect(second).toContain('Session was resumed')
    expect(second).toContain('Command: exec resume --json')
    expect(second).toContain('C flag: none')
    expect(fs.realpathSync.native(second.match(/Cwd: (.*)/)![1])).toBe(fs.realpathSync.native(cwd)) // resumed where it was started
    expect(second).toContain('sandbox_mode: "workspace-write"')
  })
  it('gives it Codex’s sign-in variables and the port, and none of the other agents’ credentials', async () => {
    const keep = { ...process.env }
    Object.assign(process.env, { OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'a', GITHUB_TOKEN: 'g', NPM_TOKEN: 'n' })
    try {
      const r = reply((await run('which env', { devPort: 5413 })).events)
      expect(r).toContain('OPENAI_API_KEY: set')
      for (const k of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'NPM_TOKEN']) expect(r).toContain(`${k}: unset`)
      expect(r).toContain('PORT: set')
    } finally {
      for (const k of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'NPM_TOKEN']) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k] }
    }
  })
  it('reports a file change as an edit', async () => {
    const { events } = await run('edit it')
    expect(events.filter((e) => e.type === 'tool_start').map((e: any) => e.name)).toEqual(['Bash', 'Edit'])
  })
  it('ignores a retry notice, and reports a failed turn as an unsuccessful result', async () => {
    expect((await run('retry please')).events.at(-1)).toMatchObject({ type: 'result', ok: true })
    const failed = await run('fail please')
    expect(failed.events.at(-1)).toMatchObject({ type: 'result', ok: false, error: 'The model is unavailable' })
    expect(failed.code).toBe(1)
  })
  it('says what is wrong when codex exits without a result because nobody is signed in', async () => {
    const r = await run('signed-out')
    expect(r.code).toBe(1)
    expect(r.events.some((e) => e.type === 'result')).toBe(false)
    expect(r.stderr).toMatch(/^OpenAI Codex is not signed in\. Run `codex login`/)
  })
  it('reports a missing CLI with where to get it, instead of hanging', async () => {
    process.env.CODEX_BIN = '/nonexistent/codex'
    expect(await run('x')).toMatchObject({ code: -1, stderr: CODEX_MISSING })
  })
  it('stops the run when interrupted', async () => {
    const events: AgentEvent[] = []
    const done = new Promise<number | null>((resolve) => {
      const r = new CodexBackend().start({ cwd, sessionId: THREAD, resume: false, prompt: 'slow please' } as any, { taskId: 't', emit: (e) => events.push(e), exit: (code) => resolve(code) })
      setTimeout(() => r.interrupt(), 400)
    })
    await done
    expect(events.some((e) => e.type === 'result')).toBe(false)
  })
  it('checks that it is installed and signed in', async () => {
    expect(await new CodexBackend().check()).toEqual({ ok: true })
    process.env.CODEX_FAKE_LOGGED_OUT = '1'
    expect(await new CodexBackend().check()).toEqual({ ok: false, problem: 'signed-out' })
    process.env.CODEX_BIN = '/nonexistent/codex'
    expect(await new CodexBackend().check()).toEqual({ ok: false, problem: 'missing' })
  })

  it('runs through the runner when the request names it, and ends with process_exit', async () => {
    const events: AgentEvent[] = []
    await new Promise<void>((resolve) => {
      const runner = new AgentRunner((_id, ev) => { events.push(ev); if (ev.type === 'process_exit') resolve() })
      runner.send('cx', { harness: 'codex', cwd, sessionId: THREAD, resume: false, prompt: 'hi' })
    })
    expect(events.map((e) => e.type)).toEqual(['session', 'tool_start', 'tool_end', 'text', 'result', 'process_exit'])
    expect(events.at(-1)).toMatchObject({ code: 0 })
  })
  it('accepts the codex harness from the renderer, and a Codex thread id as the session id', () => {
    const base = { taskId: 'a', cwd, prompt: 'x' }
    expect(validateSend(root, { ...base, sessionId: THREAD, harness: 'codex' }).req).toMatchObject({ harness: 'codex', sessionId: THREAD })
  })
})
