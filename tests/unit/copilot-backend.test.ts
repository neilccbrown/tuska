import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../electron/agentEvents'
import { AgentRunner, cloneRepo, validateSend } from '../../electron/agent'
import { ApprovalBroker, approvalKey } from '../../electron/approvals'
import {
  COPILOT_MISSING, CopilotBackend, copilotEnv, resolveCopilot, describePermission, newRunState, permissionHandler, resultEvent, toolNameFor, translateCopilotEvent,
  type CopilotClientLike, type CopilotSdk, type CopilotSessionLike,
} from '../../electron/backends/copilot'
import type { BackendRun } from '../../electron/backends/types'
import { makeRepo, tmpDir } from './helpers'

describe('translateCopilotEvent', () => {
  const tr = (ev: { type: string; data?: any }, state = newRunState(0)) => ({ out: translateCopilotEvent(ev, state), state })

  it('turns messages and reasoning into text and thinking, skipping empty ones, and counts turns', () => {
    const state = newRunState(0)
    expect(translateCopilotEvent({ type: 'assistant.message', data: { content: 'hi' } }, state)).toEqual([{ type: 'text', text: 'hi' }])
    expect(translateCopilotEvent({ type: 'assistant.message', data: { content: '  ', toolRequests: [{}] } }, state)).toEqual([])
    expect(translateCopilotEvent({ type: 'assistant.reasoning', data: { content: 'hm' } }, state)).toEqual([{ type: 'thinking', text: 'hm' }])
    expect(state.turns).toBe(2)
  })
  it('names tools as Claude does and moves a path argument to file_path', () => {
    expect(tr({ type: 'tool.execution_start', data: { toolCallId: 'c1', toolName: 'bash', arguments: { command: 'ls' } } }).out).toEqual([{ type: 'tool_start', id: 'c1', name: 'Bash', input: { command: 'ls' } }])
    expect(tr({ type: 'tool.execution_start', data: { toolCallId: 'c2', toolName: 'view', arguments: { path: '/c/a.ts' } } }).out).toEqual([{ type: 'tool_start', id: 'c2', name: 'Read', input: { path: '/c/a.ts', file_path: '/c/a.ts' } }])
    expect(toolNameFor('some_other_tool')).toBe('some_other_tool')
    expect(tr({ type: 'tool.execution_start', data: { toolCallId: 'c3', toolName: 'x', arguments: 'not an object' } }).out).toEqual([{ type: 'tool_start', id: 'c3', name: 'x', input: {} }])
  })
  it('turns tool completion into tool_end, with the error message when it failed', () => {
    expect(tr({ type: 'tool.execution_complete', data: { toolCallId: 'c1', success: true, result: { content: 'out' } } }).out).toEqual([{ type: 'tool_end', id: 'c1', ok: true, output: 'out' }])
    expect(tr({ type: 'tool.execution_complete', data: { toolCallId: 'c1', success: false, error: { message: 'nope' } } }).out).toEqual([{ type: 'tool_end', id: 'c1', ok: false, output: 'nope' }])
  })
  it('sums token usage across calls, and remembers an error for the result', () => {
    const state = newRunState(100)
    translateCopilotEvent({ type: 'assistant.usage', data: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 3 } }, state)
    translateCopilotEvent({ type: 'assistant.usage', data: { inputTokens: 5, cacheWriteTokens: 1 } }, state)
    expect(resultEvent(state, 250)).toEqual({ type: 'result', ok: true, durationMs: 150, turns: 0, tokens: { input: 15, output: 2, cacheRead: 3, cacheWrite: 1 }, denials: [], error: undefined })
    translateCopilotEvent({ type: 'session.error', data: { message: 'rate limited' } }, state)
    expect(resultEvent(state)).toMatchObject({ ok: false, error: 'rate limited' })
  })
  it('ignores events it has no use for', () => {
    for (const type of ['session.start', 'assistant.message_delta', 'user.message', 'whatever']) expect(tr({ type, data: {} }).out).toEqual([])
  })
})

describe('copilotEnv', () => {
  it('passes what Copilot needs to sign in but none of Claude’s or the clouds’ credentials, plus the dev-server port', () => {
    const e = copilotEnv(5415, undefined, { PATH: '/bin', GH_TOKEN: 'g', COPILOT_GITHUB_TOKEN: 'c', GITHUB_TOKEN: 'h', ANTHROPIC_API_KEY: 'a', AWS_SECRET_ACCESS_KEY: 's', NPM_TOKEN: 'n' }, false)
    expect(e).toEqual({ PATH: '/bin', GH_TOKEN: 'g', COPILOT_GITHUB_TOKEN: 'c', GITHUB_TOKEN: 'h', PORT: '5415', TUSKA_PORT: '5415' })
  })
  it('asks Electron to behave as plain Node, so it can run the runtime, only when it is Electron', () => {
    expect(copilotEnv(undefined, undefined, { PATH: '/bin' }, true)).toEqual({ PATH: '/bin', ELECTRON_RUN_AS_NODE: '1' })
    expect(copilotEnv(undefined, undefined, { PATH: '/bin' }, false)).toEqual({ PATH: '/bin' })
  })
})

describe('finding the Copilot CLI', () => {
  const dir = tmpDir('tuska-copilot-bin-')
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('prefers COPILOT_CLI_PATH, then a `copilot` on the PATH (or in the usual install folders), and has none otherwise', () => {
    const exe = path.join(dir, process.platform === 'win32' ? 'copilot.cmd' : 'copilot')
    fs.writeFileSync(exe, '#!/bin/sh\n', { mode: 0o755 })
    const saved = process.env.PATH
    try {
      process.env.PATH = dir
      expect(resolveCopilot({})).toBe(exe)
      expect(resolveCopilot({ COPILOT_CLI_PATH: '/custom/copilot' })).toBe('/custom/copilot')
      expect(resolveCopilot({}, () => undefined)).toBeUndefined()
    } finally { process.env.PATH = saved }
  })
  it('says where to get it, with the link', () => {
    expect(COPILOT_MISSING).toContain('https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli')
    expect(COPILOT_MISSING).toContain('COPILOT_CLI_PATH')
  })
  it('runs the CLI it found, and explains a missing one instead of passing on the SDK’s complaint', async () => {
    const saved = { cli: process.env.COPILOT_CLI_PATH, path: process.env.PATH }
    try {
      process.env.COPILOT_CLI_PATH = '/custom/copilot'
      const found = runBackend({})
      await found.exit
      expect(found.log.clientOptions[0].runtime).toMatchObject({ path: '/custom/copilot' })

      delete process.env.COPILOT_CLI_PATH
      expect(await runBackend({ startError: 'Path to Copilot CLI is required.' }).exit).toEqual({ code: -1, stderr: COPILOT_MISSING })
      expect(await runBackend({ startError: 'Could not resolve @microsoft/copilot-sdk-darwin-arm64 for Copilot CLI 1.0.121.' }).exit).toMatchObject({ stderr: COPILOT_MISSING })
      // any other failure is shown as it is
      expect(await runBackend({ startError: 'EACCES: permission denied' }).exit).toEqual({ code: -1, stderr: 'EACCES: permission denied' })
    } finally {
      if (saved.cli === undefined) delete process.env.COPILOT_CLI_PATH; else process.env.COPILOT_CLI_PATH = saved.cli
      process.env.PATH = saved.path
    }
  })
})

describe('describePermission', () => {
  it.each([
    [{ kind: 'shell', fullCommandText: 'make deploy' }, 'Bash', { command: 'make deploy' }],
    [{ kind: 'write', fileName: 'a.ts' }, 'Write', { file_path: 'a.ts' }],
    [{ kind: 'url', url: 'https://x.test' }, 'WebFetch', { url: 'https://x.test' }],
    [{ kind: 'mcp', toolName: 'srv-tool', args: { q: 1 } }, 'srv-tool', { q: 1 }],
    [{ kind: 'memory' }, 'memory', {}],
  ])('describes %j', (req, toolName, input) => expect(describePermission(req)).toEqual({ toolName, input }))
})

describe('permissionHandler', () => {
  const cwd = '/work/checkout'
  const broker = () => new ApprovalBroker(() => {})
  const shell = (cmd: string) => ({ kind: 'shell', fullCommandText: cmd })

  it('always allows reading, and writing inside the checkout, without asking', async () => {
    const h = permissionHandler(cwd, undefined, newRunState())
    expect(await h({ kind: 'read', path: '/etc/hosts' })).toEqual({ kind: 'approve-once' })
    expect(await h({ kind: 'write', fileName: 'src/a.ts' })).toEqual({ kind: 'approve-once' })
    expect(await h({ kind: 'write', fileName: '/work/checkout/b.ts' })).toEqual({ kind: 'approve-once' })
  })
  it('does not auto-allow a write outside the checkout, nor anything a managed policy wants a person to confirm', async () => {
    const state = newRunState()
    const h = permissionHandler(cwd, undefined, state)
    expect(await h({ kind: 'write', fileName: '../other/x' })).toMatchObject({ kind: 'reject' })
    expect(await h({ kind: 'write', fileName: '/etc/passwd' })).toMatchObject({ kind: 'reject' })
    expect(await h({ kind: 'read', path: 'a', managedApprovalRequired: true })).toMatchObject({ kind: 'reject' })
    expect(state.denials).toHaveLength(3)
  })
  it('refuses everything else when there is no approval broker, and records the denial', async () => {
    const state = newRunState()
    expect(await permissionHandler(cwd, undefined, state)(shell('rm -rf x'))).toEqual({ kind: 'reject', feedback: 'This action requires approval' })
    expect(state.denials).toEqual([{ tool: 'Bash', detail: 'rm -rf x' }])
  })
  it('asks the user for anything else and follows the answer', async () => {
    const asked: any[] = []
    const b = new ApprovalBroker((r) => { asked.push(r); setTimeout(() => b.respond(r.id, r.input.command === 'ok' ? { allow: true } : { allow: false, message: 'Nope' }), 5) })
    const state = newRunState()
    const h = permissionHandler(cwd, b.beginDirectRun('t1'), state)
    expect(await h(shell('ok'))).toEqual({ kind: 'approve-once' })
    expect(await h(shell('bad'))).toEqual({ kind: 'reject', feedback: 'Nope' })
    expect(asked.map((r) => [r.taskId, r.toolName, r.input])).toEqual([['t1', 'Bash', { command: 'ok' }], ['t1', 'Bash', { command: 'bad' }]])
    expect(state.denials).toEqual([{ tool: 'Bash', detail: 'bad' }])
  })
  it('does not ask again for an action the task already allows, or when the user chose to remember it', async () => {
    const asked: any[] = []
    const b = new ApprovalBroker((r) => { asked.push(r); setTimeout(() => b.respond(r.id, { allow: true, remember: true }), 5) })
    const allowed = permissionHandler(cwd, b.beginDirectRun('t', [approvalKey('Bash', { command: 'make' })]), newRunState())
    expect(await allowed(shell('make'))).toEqual({ kind: 'approve-once' })
    expect(asked).toHaveLength(0)
    const h = permissionHandler(cwd, b.beginDirectRun('t'), newRunState())
    await h(shell('deploy')); await h(shell('deploy'))
    expect(asked).toHaveLength(1)
  })
  it('cancels a question still open when the run ends', async () => {
    const b = new ApprovalBroker(() => {})
    const run = b.beginDirectRun('t')
    const pending = run.ask('Bash', { command: 'x' })
    run.end()
    expect(await pending).toMatchObject({ allow: false })
  })
})

// ---- The backend, against a scripted stand-in for the SDK ----

interface Script {
  authenticated?: boolean
  statusMessage?: string
  startError?: string
  resumeError?: string
  sendError?: string
  /** Events to emit after the prompt is sent; the last should normally be session.idle. */
  events?: { type: string; data?: any }[]
}

function fakeSdk(script: Script = {}) {
  const log = { clientOptions: [] as any[], created: [] as any[], resumed: [] as any[], sent: [] as string[], attachments: [] as any[], aborted: 0, disconnected: 0, stopped: 0, started: 0 }
  const session: CopilotSessionLike = (() => {
    let handler: (e: { type: string; data?: any }) => void = () => {}
    return {
      on(h) { handler = h; return () => {} },
      async send({ prompt, attachments }) {
        log.sent.push(prompt)
        log.attachments.push(attachments)
        if (script.sendError) throw new Error(script.sendError)
        for (const e of script.events ?? [{ type: 'session.idle' }]) setTimeout(() => handler(e), 0)
      },
      async abort() { log.aborted++; setTimeout(() => handler({ type: 'session.idle', data: { aborted: true } }), 0) },
      async disconnect() { log.disconnected++ },
    }
  })()
  const client: CopilotClientLike = {
    async start() { log.started++; if (script.startError) throw new Error(script.startError) },
    async stop() { log.stopped++; return [] },
    async getAuthStatus() { return { isAuthenticated: script.authenticated !== false, statusMessage: script.statusMessage } },
    async createSession(o) { log.created.push(o); return session },
    async resumeSession(id, o) { log.resumed.push([id, o]); if (script.resumeError) throw new Error(script.resumeError); return session },
  }
  const sdk: CopilotSdk = {
    CopilotClient: class { constructor(o: Record<string, unknown>) { log.clientOptions.push(o); return client as any } } as any,
    RuntimeConnection: { forSpawnedStdio: (o) => ({ kind: 'spawned-stdio', ...o }) },
    defineTool: (name, config) => ({ name, ...config }),
  }
  return { sdk, log }
}

const SESSION = '123e4567-e89b-42d3-a456-426614174000'
const req = (over: Record<string, unknown> = {}) => ({ cwd: '/work/c', sessionId: SESSION, resume: false, prompt: 'do it', ...over })

function runBackend(script: Script, over: Record<string, unknown> = {}, ctxOver: Record<string, unknown> = {}, find?: (name: string) => string | undefined) {
  const { sdk, log } = fakeSdk(script)
  const events: AgentEvent[] = []
  const backend = new CopilotBackend(async () => sdk, find ?? (() => undefined))
  let run!: BackendRun
  const exit = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    run = backend.start(req(over) as any, { taskId: 't', emit: (e) => events.push(e), exit: (code, stderr) => resolve({ code, stderr }), ...ctxOver })
  })
  return { exit, events, log, backend, run }
}

describe('CopilotBackend', () => {
  it('gives the session a show_diff tool that runs in this process, skips the permission prompt, and asks the app to open the diff', async () => {
    const r = runBackend({ events: [{ type: 'session.idle' }] })
    await r.exit
    const tools = r.log.created[0].tools.definitions
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({ name: 'show_diff', skipPermission: true })
    expect(r.events.filter((e) => e.type === 'ui_request')).toEqual([])
    expect(tools[0].handler()).toMatch(/diff is now open/)
    expect(r.events).toContainEqual({ type: 'ui_request', action: 'show_diff' })
  })

  it('starts a runtime in the checkout with the task’s environment, creates the session with the app’s id, and reports the run', async () => {
    const r = runBackend({ events: [
      { type: 'assistant.message', data: { content: 'Hello' } },
      { type: 'tool.execution_start', data: { toolCallId: 'c', toolName: 'bash', arguments: { command: 'ls' } } },
      { type: 'tool.execution_complete', data: { toolCallId: 'c', success: true, result: { content: 'a' } } },
      { type: 'assistant.usage', data: { inputTokens: 4, outputTokens: 1 } },
      { type: 'session.idle' },
    ] }, { model: 'gpt-5', effort: 'high', devPort: 5413, extraInstructions: 'be brief' })
    expect(await r.exit).toEqual({ code: null, stderr: '' })
    expect(r.events.map((e) => e.type)).toEqual(['session', 'text', 'tool_start', 'tool_end', 'result'])
    expect(r.events.at(-1)).toMatchObject({ ok: true, turns: 1, tokens: { input: 4, output: 1 } })
    const runtime = r.log.clientOptions[0].runtime
    expect(runtime).toMatchObject({ kind: 'spawned-stdio', workingDirectory: '/work/c' })
    expect(runtime.env).toMatchObject({ PORT: '5413', TUSKA_PORT: '5413' })
    expect(runtime.env).not.toHaveProperty('ANTHROPIC_API_KEY')
    const o = r.log.created[0]
    expect(o).toMatchObject({ sessionId: SESSION, workingDirectory: '/work/c', model: 'gpt-5', reasoningEffort: 'high', systemMessage: { mode: 'append' } })
    expect(o.systemMessage.content).toContain('<task-meta>')
    expect(o.systemMessage.content).toContain('be brief')
    expect(o.systemMessage.content).toContain('5413')
    expect(r.log.sent).toEqual(['do it'])
    // the session and the runtime are both shut down afterwards
    expect([r.log.disconnected, r.log.stopped]).toEqual([1, 1])
  })

  it('leaves model and effort out when none was asked for, so Copilot uses its own default', async () => {
    const r = runBackend({})
    await r.exit
    expect(r.log.created[0]).not.toHaveProperty('model')
    expect(r.log.created[0]).not.toHaveProperty('reasoningEffort')
  })

  it('resumes the session on a later prompt, and starts it afresh if it is not there', async () => {
    const resumed = runBackend({}, { resume: true })
    await resumed.exit
    expect(resumed.log.resumed[0][0]).toBe(SESSION)
    expect(resumed.log.created).toHaveLength(0)
    const lost = runBackend({ resumeError: 'no such session' }, { resume: true })
    await lost.exit
    expect(lost.log.created[0]).toMatchObject({ sessionId: SESSION })
  })

  it('reports a failed run as an unsuccessful result with the error', async () => {
    const r = runBackend({ events: [{ type: 'session.error', data: { message: 'quota exceeded' } }, { type: 'session.idle' }] })
    await r.exit
    expect(r.events.at(-1)).toMatchObject({ type: 'result', ok: false, error: 'quota exceeded' })
  })

  it('does not run when Copilot is not signed in, and says what to do', async () => {
    const r = runBackend({ authenticated: false })
    const exit = await r.exit
    expect(exit.code).toBe(1)
    expect(exit.stderr).toMatch(/not signed in/i)
    expect(exit.stderr).toMatch(/gh auth login/)
    expect(r.log.created).toHaveLength(0)
    expect(r.log.stopped).toBe(1)
  })

  it('reports a runtime that cannot start, or a prompt that cannot be sent, as an exit with the message', async () => {
    expect(await runBackend({ startError: 'spawn EACCES' }).exit).toEqual({ code: -1, stderr: 'spawn EACCES' })
    const noSdk = new CopilotBackend(async () => { throw new Error("Cannot find package '@microsoft/copilot-sdk'") })
    expect(await new Promise((resolve) => noSdk.start(req() as any, { taskId: 't', emit: () => {}, exit: (code, stderr) => resolve({ code, stderr }) }))).toMatchObject({ code: -1, stderr: expect.stringContaining('copilot-sdk') })
    const r = runBackend({ sendError: 'connection lost' })
    expect(await r.exit).toEqual({ code: -1, stderr: 'connection lost' })
    expect([r.log.disconnected, r.log.stopped]).toEqual([1, 1])
  })

  it('sends a mid-run message as immediate, only while the run is going', async () => {
    const r = runBackend({ events: [] })
    expect(await r.run.steer!('too early')).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await r.run.steer!('also')).toBe(true)
    expect(r.log.sent).toEqual(['do it', 'also'])
    r.run.interrupt()
    await r.exit
    expect(await r.run.steer!('too late')).toBe(false)
  })

  it('stops the run when interrupted, without reporting a result, and exits once', async () => {
    const r = runBackend({ events: [] }) // the fake never goes idle by itself
    await new Promise((resolve) => setTimeout(resolve, 20))
    r.run.interrupt()
    expect(await r.exit).toEqual({ code: null, stderr: '' })
    expect(r.log.aborted).toBe(1)
    expect(r.events.some((e) => e.type === 'result')).toBe(false)
    expect([r.log.disconnected, r.log.stopped]).toEqual([1, 1])
  })

  /** A run that never goes idle, on a runtime whose process is `runtime`, with the calls made to stop it noted in order. */
  async function stuckRun(stopping: { windows: boolean }, hang: ('abort' | 'disconnect' | 'stop')[] = []) {
    const { sdk, log } = fakeSdk({ events: [] })
    const calls: string[] = []
    const runtime = { pid: 1 } as ChildProcess
    const client = new sdk.CopilotClient({})
    const session = await client.createSession({})
    client.cliProcess = runtime
    const step = (name: 'abort' | 'disconnect' | 'stop') => () => { calls.push(name); return hang.includes(name) ? new Promise<never>(() => {}) : Promise.resolve() }
    session.abort = step('abort'); session.disconnect = step('disconnect'); client.stop = step('stop')
    const backend = new CopilotBackend(async () => sdk, () => undefined, { ...stopping, graceMs: 20, kill: (c) => { expect(c).toBe(runtime); calls.push('kill') } })
    let run!: BackendRun
    const exit = new Promise<number | null>((resolve) => { run = backend.start(req() as any, { taskId: 't', emit: () => {}, exit: (code) => resolve(code) }) })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(log.sent).toEqual(['do it'])
    run.interrupt()
    expect(await exit).toBeNull()
    return calls
  }

  it('kills the whole runtime tree on Windows, before anything else can orphan what it is running', async () => {
    expect(await stuckRun({ windows: true })).toEqual(['kill', 'stop'])
  })

  it('leaves a runtime that shuts down when asked to do so', async () => {
    expect(await stuckRun({ windows: false })).toEqual(['abort', 'disconnect', 'stop'])
  })

  it.each([['abort', ['abort', 'kill']], ['disconnect', ['abort', 'disconnect', 'kill']], ['stop', ['abort', 'disconnect', 'stop', 'kill']]] as const)(
    'kills the runtime, and still exits, if %s is never answered', async (hung, expected) => {
      expect(await stuckRun({ windows: false }, [hung])).toEqual(expected)
    })

  it('can reach the runtime process of the real SDK', async () => {
    const { CopilotClient } = await import('@microsoft/copilot-sdk')
    expect(new CopilotClient({ mode: 'coding-agent' })).toHaveProperty('cliProcess')
  })

  it('does not even create a session if it was interrupted while starting', async () => {
    const { sdk, log } = fakeSdk({})
    const backend = new CopilotBackend(async () => sdk)
    const exit = new Promise<number | null>((resolve) => {
      const run = backend.start(req() as any, { taskId: 't', emit: () => {}, exit: (code) => resolve(code) })
      run.interrupt()
    })
    expect(await exit).toBeNull()
    expect(log.created).toHaveLength(0)
    expect(log.sent).toHaveLength(0)
  })

  it('routes permission requests to the approval broker', async () => {
    const asked: any[] = []
    const broker = new ApprovalBroker((a) => { asked.push(a); setTimeout(() => broker.respond(a.id, { allow: true }), 5) })
    ;(broker as any).port = 1 // ready, without listening
    const r = runBackend({}, {}, { broker })
    await r.exit
    const onRequest = r.log.created[0].permissions.onRequest
    expect(await onRequest({ kind: 'shell', fullCommandText: 'make' })).toEqual({ kind: 'approve-once' })
    expect(asked[0]).toMatchObject({ taskId: 't', toolName: 'Bash', input: { command: 'make' } })
  })

  it('checks that Copilot is installed and signed in', async () => {
    expect(await new CopilotBackend(async () => fakeSdk({}).sdk).check()).toEqual({ ok: true })
    expect(await new CopilotBackend(async () => fakeSdk({ authenticated: false }).sdk).check()).toEqual({ ok: false, problem: 'signed-out' })
    expect(await new CopilotBackend(async () => fakeSdk({ startError: 'x' }).sdk).check()).toEqual({ ok: false, problem: 'missing' })
  })
})

describe('AgentRunner with the Copilot harness', () => {
  let origin: string, root: string
  beforeAll(() => { origin = makeRepo(); root = tmpDir('tuska-copilot-') })
  afterAll(() => { fs.rmSync(origin, { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true }) })

  it('runs a prompt with the Copilot backend when the request names it, and ends with process_exit', async () => {
    const cwd = await cloneRepo(root, 'c1', `file://${origin}`)
    const { sdk } = fakeSdk({ events: [{ type: 'assistant.message', data: { content: 'Hi there' } }, { type: 'session.idle' }] })
    const events: any[] = []
    await new Promise<void>((resolve) => {
      const runner = new AgentRunner((_id, ev) => { events.push(ev); if (ev.type === 'process_exit') resolve() }, undefined, { backends: { copilot: new CopilotBackend(async () => sdk) } })
      runner.send('c1', { harness: 'copilot', cwd, sessionId: SESSION, resume: false, prompt: 'hi' })
    })
    expect(events.map((e) => e.type)).toEqual(['session', 'text', 'result', 'process_exit'])
    expect(events.at(-1)).toMatchObject({ code: null })
  })

  it('sends attached images as blob attachments, and none when there are none', async () => {
    const cwd = await cloneRepo(root, 'img1', `file://${origin}`)
    const { sdk, log } = fakeSdk()
    const send = (images?: any[]) => new Promise<void>((resolve) => {
      const runner = new AgentRunner((_id, ev) => { if (ev.type === 'process_exit') resolve() }, undefined, { backends: { copilot: new CopilotBackend(async () => sdk) } })
      runner.send('img1', { harness: 'copilot', cwd, sessionId: SESSION, resume: false, prompt: 'hi', ...(images ? { images } : {}) } as any)
    })
    await send()
    expect(log.attachments[0]).toBeUndefined()
    // The runner passes the request on as validated, so give the backend the shape validateSend produces.
    const backend = new CopilotBackend(async () => sdk)
    await new Promise<void>((resolve) => backend.start({ harness: 'copilot', cwd, sessionId: SESSION, resume: false, prompt: 'hi', images: [{ mediaType: 'image/png', data: 'QQ==', path: '/x/a.png', name: 'a.png' }] }, { taskId: 'img1', emit: () => {}, exit: () => resolve() }))
    expect(log.attachments[1]).toEqual([{ type: 'blob', data: 'QQ==', mimeType: 'image/png', displayName: 'a.png' }])
  })

  it('reports an interrupted Copilot run as deliberate', async () => {
    const cwd = await cloneRepo(root, 'c2', `file://${origin}`)
    const { sdk } = fakeSdk({ events: [] })
    const events: any[] = []
    const runner = new AgentRunner((_id, ev) => { events.push(ev) }, undefined, { backends: { copilot: new CopilotBackend(async () => sdk) } })
    runner.send('c2', { harness: 'copilot', cwd, sessionId: SESSION, resume: false, prompt: 'hi' })
    await new Promise((r) => setTimeout(r, 30))
    expect(runner.interrupt('c2')).toBe(true)
    await new Promise<void>((resolve) => { const t = setInterval(() => { if (events.some((e) => e.type === 'process_exit')) { clearInterval(t); resolve() } }, 5) })
    expect(events.at(-1)).toMatchObject({ type: 'process_exit', interrupted: true })
    expect(runner.runningIds()).toEqual([])
  })

  it('validates the harness from the renderer', async () => {
    const cwd = await cloneRepo(root, 'c3', `file://${origin}`)
    const base = { taskId: 'a', cwd, sessionId: SESSION, prompt: 'x' }
    expect(validateSend(root, { ...base, harness: 'copilot' }).req.harness).toBe('copilot')
    expect(validateSend(root, { ...base, harness: 'claude' }).req.harness).toBe('claude')
    expect(validateSend(root, base).req.harness).toBeUndefined()
    expect(validateSend(root, { ...base, harness: null }).req.harness).toBeUndefined()
    for (const bad of ['gemini', '', 5, {}, '__proto__', 'constructor']) expect(() => validateSend(root, { ...base, harness: bad })).toThrow('Invalid coding agent')
  })

  it('uses the Claude backend when no harness is named', () => {
    const runner = new AgentRunner(() => {})
    expect(runner.backend().id).toBe('claude')
    expect(runner.backend('copilot').id).toBe('copilot')
    expect(path.basename(__filename)).toBeTruthy()
  })
})
