import fs from 'node:fs'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { AgentRunner, cloneRepo, validateSend } from '../../electron/agent'
import { APPROVAL_SERVER, APPROVAL_TOOL, approvalKey, ApprovalBroker, type ApprovalRequest } from '../../electron/approvals'
import { scriptBin } from '../scriptBin'
import { makeRepo, tmpDir } from './helpers'

const FAKE_CLAUDE = scriptBin(path.resolve('tests/fixtures/fake-claude.mjs'))

describe('approvalKey', () => {
  it('ignores the free-text description and key order, but not the command', () => {
    const a = approvalKey('Bash', { command: 'ls', description: 'List files' })
    expect(approvalKey('Bash', { description: 'Something else', command: 'ls' })).toBe(a)
    expect(approvalKey('Bash', { command: 'ls -la' })).not.toBe(a)
    expect(approvalKey('Edit', { command: 'ls' })).not.toBe(a)
  })
  it('is stable for nested input', () => {
    expect(approvalKey('T', { b: { y: 1, x: [1, { z: 2, a: 1 }] }, a: 1 })).toBe(approvalKey('T', { a: 1, b: { x: [1, { a: 1, z: 2 }], y: 1 } }))
  })
})

describe('ApprovalBroker (over real HTTP with an MCP client, as Claude uses it)', () => {
  let broker: ApprovalBroker
  let requests: ApprovalRequest[]
  let uiRequests: [string, string][]
  beforeAll(() => { requests = []; uiRequests = []; broker = new ApprovalBroker((r) => requests.push(r), (taskId, action) => uiRequests.push([taskId, action])) })
  afterEach(() => { requests.length = 0 })
  afterAll(() => broker.stop())

  /** Connects the way the CLI does: reading the --mcp-config file the broker hands out, once, before connecting. */
  async function connect(taskId: string, rules: string[] = []) {
    if (!broker.ready) await broker.start()
    const run = broker.beginRun(taskId, rules)
    const file = run.args[run.args.indexOf('--mcp-config') + 1]
    const server = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers[APPROVAL_SERVER]
    const token = /^Bearer (.+)$/.exec(server.headers.Authorization)![1]
    expect(JSON.stringify(run.args)).not.toContain(token) // the token is not on the command line...
    expect(Object.keys(run)).not.toContain('env') // ...nor handed over in the environment
    const client = new Client({ name: 't', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
    const ask = async (tool: string, input: object) => JSON.parse(((await client.callTool({ name: 'approve', arguments: { tool_name: tool, input } })).content as any)[0].text)
    return { run, client, ask, token, url: server.url as string }
  }
  const waitForRequest = async () => { await expect.poll(() => requests.length).toBeGreaterThan(0); return requests[0] }

  it('uses a tool name Claude can find, and avoids the reserved "ide" server name', () => {
    expect(APPROVAL_TOOL).toBe('mcp__tuska__approve')
    expect(APPROVAL_SERVER).not.toBe('ide')
  })

  it('exposes the approve and show_diff tools', async () => {
    const { client } = await connect('t1')
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['approve', 'show_diff'])
  })

  it('show_diff asks the app to open the task\'s diff, without an approval card, and is allowed in advance', async () => {
    const { client, run } = await connect('t-diff')
    await client.callTool({ name: 'show_diff', arguments: {} })
    expect(uiRequests).toEqual([['t-diff', 'show_diff']])
    expect(requests).toHaveLength(0)
    expect(run.args).toContain('mcp__tuska__show_diff')
    uiRequests.length = 0
  })

  it('asks the UI and returns allow with the original input when approved', async () => {
    const { ask } = await connect('task-a')
    const pending = ask('Bash', { command: 'gh issue view 1', description: 'View it' })
    const r = await waitForRequest()
    expect(r).toMatchObject({ taskId: 'task-a', toolName: 'Bash', input: { command: 'gh issue view 1' } })
    expect(broker.respond(r.id, { allow: true })).toBe(true)
    expect(await pending).toEqual({ behavior: 'allow', updatedInput: { command: 'gh issue view 1', description: 'View it' } })
  })

  it('returns deny with the message when refused', async () => {
    const { ask } = await connect('t2')
    const pending = ask('Bash', { command: 'rm -rf /' })
    const r = await waitForRequest()
    broker.respond(r.id, { allow: false, message: 'Absolutely not' })
    expect(await pending).toEqual({ behavior: 'deny', message: 'Absolutely not' })
  })

  it('answers a request only once', async () => {
    const { ask } = await connect('t3')
    const pending = ask('Bash', { command: 'x' })
    const r = await waitForRequest()
    expect(broker.respond(r.id, { allow: true })).toBe(true)
    expect(broker.respond(r.id, { allow: false })).toBe(false)
    expect(broker.respond('no-such-id', { allow: true })).toBe(false)
    expect((await pending).behavior).toBe('allow')
  })

  it('remembers "allow for this task" so the same action is not asked about again, but a different one is', async () => {
    const { ask } = await connect('t4')
    const first = ask('Bash', { command: 'make test', description: 'Run tests' })
    const r = await waitForRequest()
    broker.respond(r.id, { allow: true, remember: true })
    await first
    requests.length = 0

    expect((await ask('Bash', { command: 'make test', description: 'A differently worded description' })).behavior).toBe('allow')
    expect(requests).toHaveLength(0) // answered from the remembered rule, no prompt
    const other = ask('Bash', { command: 'make deploy' })
    await waitForRequest()
    expect(requests[0].input.command).toBe('make deploy')
    broker.respond(requests[0].id, { allow: false })
    await other
  })

  it('starts a run with rules the user granted earlier in the task', async () => {
    const { ask } = await connect('t5', [approvalKey('Bash', { command: 'make test' })])
    expect((await ask('Bash', { command: 'make test' })).behavior).toBe('allow')
    expect(requests).toHaveLength(0)
  })

  it('denies anything still waiting when the run ends', async () => {
    const { ask, run } = await connect('t6')
    const pending = ask('Bash', { command: 'sleep 99' })
    await waitForRequest()
    run.end()
    expect((await pending).behavior).toBe('deny')
  })

  it('keeps the token in a private file that is deleted once Claude has connected', async () => {
    if (!broker.ready) await broker.start()
    const run = broker.beginRun('t-file')
    const file = run.args[run.args.indexOf('--mcp-config') + 1]
    if (process.platform !== 'win32') {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700)
    }
    const server = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers[APPROVAL_SERVER]
    expect(fs.existsSync(file)).toBe(true) // still there: nothing has connected yet
    const client = new Client({ name: 't', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: { Authorization: server.headers.Authorization } } }))
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.existsSync(path.dirname(file))).toBe(false)
    expect((await client.listTools()).tools.length).toBe(2) // the connection itself carries on working
    run.end()
  })

  it('removes the file when a run ends without ever connecting, and when the broker stops', () => {
    const a = broker.beginRun('t-never')
    const fa = a.args[a.args.indexOf('--mcp-config') + 1]
    expect(fs.existsSync(fa)).toBe(true)
    a.end()
    expect(fs.existsSync(fa)).toBe(false)

    const other = new ApprovalBroker(() => {})
    // (a broker that never started still hands out a file, so stop() must clean up for it too)
    const b = other.beginRun('t-stop')
    const fb = b.args[b.args.indexOf('--mcp-config') + 1]
    other.stop()
    expect(fs.existsSync(fb)).toBe(false)
  })

  it('rejects requests with a missing, wrong, or finished token', async () => {
    const { url, token, run } = await connect('t7')
    const post = (headers: Record<string, string>) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: '{}' })
    expect((await post({})).status).toBe(401)
    expect((await post({ authorization: 'Bearer nope' })).status).toBe(401)
    run.end()
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(401) // the token dies with the run
  })

  it('only listens on loopback, and does not serve GET', async () => {
    const { url, token } = await connect('t8')
    expect(new URL(url).hostname).toBe('127.0.0.1')
    expect((await fetch(url, { headers: { authorization: `Bearer ${token}` } })).status).toBe(405)
  })
})

describe('AgentRunner with approvals (fake claude)', () => {
  let origin: string, root: string
  beforeAll(() => { origin = makeRepo(); root = tmpDir('tuska-appr-'); process.env.CLAUDE_BIN = FAKE_CLAUDE })
  afterAll(() => { fs.rmSync(origin, { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true }) })

  async function run(prompt: string, decide: (r: ApprovalRequest) => Parameters<ApprovalBroker['respond']>[1] | undefined, allowRules?: string[]) {
    const events: any[] = []
    let broker!: ApprovalBroker
    const finished = new Promise<void>((resolve) => {
      broker = new ApprovalBroker((r) => { events.push({ type: 'approval_request', ...r }); const d = decide(r); if (d) setTimeout(() => broker.respond(r.id, d), 20) })
      const runner = new AgentRunner((_id, ev: any) => { events.push(ev); if (ev.type === 'process_exit') resolve() }, broker)
      broker.start().then(async () => {
        const cwd = await cloneRepo(root, 'r' + Math.random().toString(36).slice(2, 8), `file://${origin}`)
        runner.send('t', { cwd, sessionId: '123e4567-e89b-42d3-a456-426614174000', resume: false, prompt, allowRules })
      })
    })
    await finished
    broker.stop()
    return events
  }
  const toolResult = (evs: any[], id: string) => evs.find((e) => e.type === 'tool_end' && e.id === id)

  it('pauses the run for a request, then carries on when allowed', async () => {
    const evs = await run('approval please', () => ({ allow: true }))
    const req = evs.find((e) => e.type === 'approval_request')
    expect(req).toMatchObject({ toolName: 'Bash', input: { command: 'make deploy' } })
    expect(toolResult(evs, 'tool_3')).toMatchObject({ output: 'deployed OK' })
    expect(evs.find((e) => e.type === 'result').denials).toEqual([])
  })
  it('tells the agent when refused, and records the denial', async () => {
    const evs = await run('approval please', () => ({ allow: false, message: 'Nope' }))
    expect(toolResult(evs, 'tool_3')).toMatchObject({ ok: false, output: 'Nope' })
    expect(evs.find((e) => e.type === 'result').denials).toHaveLength(1)
  })
  it('does not ask again for an action the task already allows', async () => {
    const evs = await run('approval please', () => undefined, [approvalKey('Bash', { command: 'make deploy' })])
    expect(evs.some((e) => e.type === 'approval_request')).toBe(false)
    expect(toolResult(evs, 'tool_3')).toMatchObject({ output: 'deployed OK' })
  })
  it('behaves as before (denied) when no broker is configured', async () => {
    const evs: any[] = []
    await new Promise<void>((resolve) => {
      new AgentRunner((_i, ev: any) => { evs.push(ev); if (ev.type === 'process_exit') resolve() }).send('t', { cwd: origin, sessionId: '123e4567-e89b-42d3-a456-426614174000', resume: false, prompt: 'approval please' })
    })
    expect(toolResult(evs, 'tool_3')).toMatchObject({ ok: false, output: 'This command requires approval' })
  })
  it('passes a read-only request through only when it is exactly true', async () => {
    const cwd = await cloneRepo(root, 'ro1', `file://${origin}`)
    const base = { taskId: 'a', cwd, sessionId: '123e4567-e89b-42d3-a456-426614174000', prompt: 'x' }
    expect(validateSend(root, { ...base, readOnly: true }).req.readOnly).toBe(true)
    expect(validateSend(root, { ...base, readOnly: 'yes' }).req.readOnly).toBeUndefined()
    expect(validateSend(root, base).req.readOnly).toBeUndefined()
  })
  it('validates allow rules from the renderer', async () => {
    const cwd = await cloneRepo(root, 'rules1', `file://${origin}`)
    const base = { taskId: 'a', cwd, sessionId: '123e4567-e89b-42d3-a456-426614174000', prompt: 'x' }
    expect(() => validateSend(root, { ...base, allowRules: [1] })).toThrow('Invalid allow rules')
    expect(() => validateSend(root, { ...base, allowRules: Array(501).fill('x') })).toThrow('Invalid allow rules')
    expect(validateSend(root, { ...base, allowRules: ['a\nb'] }).req.allowRules).toEqual(['a\nb'])
    expect(validateSend(root, base).req.allowRules).toEqual([])
  })
})

import { allowedInput, cleanAnswers } from '../../electron/approvals'
import { buildAnswers, parseQuestions } from '../../src/model/questions'

describe('questions (AskUserQuestion)', () => {
  const input = { questions: [{ question: 'Q1?', header: 'h', multiSelect: false, options: [{ label: 'A', description: 'a' }] }] }
  it('adds the answers to the input handed back to the agent, only for the question tool', () => {
    expect(allowedInput('AskUserQuestion', input, { allow: true, answers: { 'Q1?': 'A' } })).toEqual({ ...input, answers: { 'Q1?': 'A' } })
    expect(allowedInput('Bash', { command: 'ls' }, { allow: true, answers: { x: 'y' } })).toEqual({ command: 'ls' })
    expect(allowedInput('AskUserQuestion', input, { allow: true })).toBe(input)
  })
  it('only trusts string answers from the renderer', () => {
    expect(cleanAnswers({ a: 'x', b: 1, c: { d: 1 } })).toEqual({ a: 'x' })
    expect(cleanAnswers([1])).toBeUndefined()
    expect(cleanAnswers(undefined)).toBeUndefined()
  })
  it('parses questions defensively and needs every one answered', () => {
    const qs = parseQuestions({ questions: [null, { question: 3 }, ...input.questions] })
    expect(qs).toHaveLength(1)
    expect(buildAnswers(qs, [{ picked: [], other: '  ' }])).toBeUndefined()
    expect(buildAnswers(qs, [{ picked: ['A'], other: 'more' }])).toEqual({ 'Q1?': 'A, more' })
    expect(buildAnswers([], [])).toBeUndefined()
  })
})
