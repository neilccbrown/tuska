import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../electron/agentEvents'
import { validateSend } from '../../electron/agent'
import { ApprovalBroker, type Decision } from '../../electron/approvals'
import {
  GATE_SOURCE, PI_MISSING, PiBackend, decideTool, newPiState, piArgs, piEnv, piResult, resolvePi, translatePiEvent, writableInCheckout,
} from '../../electron/backends/pi'
import { runHarnessText } from '../../electron/oneShot'
import { scriptBin } from '../scriptBin'
import { canSymlink, makeRepo, tmpDir } from './helpers'

const FAKE_PI = scriptBin(path.resolve('tests/fixtures/fake-pi.mjs'))
const SESSION = '01a24533-14a7-78a3-8c62-66b5ffd465b1'
const req = (over: Record<string, unknown> = {}) => ({ cwd: '/c', sessionId: SESSION, resume: false, prompt: 'hi', ...over }) as any

describe('translatePiEvent', () => {
  const assistant = (content: unknown[], over: Record<string, unknown> = {}) => ({ type: 'message_end', message: { role: 'assistant', content, stopReason: 'stop', usage: { input: 10, output: 2, cacheRead: 3, cacheWrite: 4, cost: { total: 0.5 } }, ...over } })

  it('reports text and thinking, skipping empty blocks and tool calls, and adds up usage and cost', () => {
    const state = newPiState(0)
    const out = translatePiEvent(assistant([{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: '  ' }, { type: 'toolCall' }, { type: 'text', text: 'yes' }]), state)
    expect(out).toEqual([{ type: 'thinking', text: 'hm' }, { type: 'text', text: 'yes' }])
    translatePiEvent(assistant([]), state)
    expect(piResult(state)).toMatchObject({ ok: true, turns: 2, costUsd: 1, tokens: { input: 20, output: 4, cacheRead: 6, cacheWrite: 8 } })
  })

  it('ignores messages that are not the model’s, and events it does not know', () => {
    const state = newPiState()
    for (const ev of [{ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: 'me' }] } }, { type: 'message_update' }, { type: 'agent_end' }, null]) expect(translatePiEvent(ev, state)).toEqual([])
    expect(state.turns).toBe(0)
  })

  it('names tools as Claude does, and passes on a failed result and an edit’s patch', () => {
    const state = newPiState()
    expect(translatePiEvent({ type: 'tool_execution_start', toolCallId: 'c1', toolName: 'read', args: { path: 'a.txt', limit: 2 } }, state)).toEqual([{ type: 'tool_start', id: 'c1', name: 'Read', input: { file_path: 'a.txt', limit: 2 } }])
    expect(translatePiEvent({ type: 'tool_execution_start', toolCallId: 'c2', toolName: 'my_tool' }, state)).toEqual([{ type: 'tool_start', id: 'c2', name: 'my_tool', input: {} }])
    expect(translatePiEvent({ type: 'tool_execution_end', toolCallId: 'c1', isError: true, result: { content: [{ type: 'text', text: 'no such file' }] } }, state)).toEqual([{ type: 'tool_end', id: 'c1', ok: false, output: 'no such file' }])
    expect(translatePiEvent({ type: 'tool_execution_end', toolCallId: 'c3', result: { details: { patch: '--- a\n+++ a\n@@ -1 +1 @@\n-x\n+y\n' } } }, state)).toEqual([{ type: 'tool_end', id: 'c3', ok: true, output: '', patch: ['@@ -1 +1 @@', '-x', '+y'] }])
  })

  it('fails the run for a model error, unless a retry then succeeds', () => {
    const state = newPiState()
    translatePiEvent(assistant([], { stopReason: 'error', errorMessage: '529 overloaded' }), state)
    expect(piResult(state)).toMatchObject({ ok: false, error: '529 overloaded' })
    translatePiEvent(assistant([{ type: 'text', text: 'ok' }]), state)
    expect(piResult(state)).toMatchObject({ ok: true })
  })

  it('says how to sign in when the provider rejects the key', () => {
    expect(piResult(newPiState(), '401: bad api key')).toMatchObject({ ok: false, error: expect.stringMatching(/^pi could not sign in to a model provider[\s\S]*401: bad api key$/) })
  })
})

describe('what pi may do without asking', () => {
  let cwd = ''
  let outside = ''
  beforeAll(() => {
    cwd = tmpDir('tuska-pi-gate-'); outside = tmpDir('tuska-pi-outside-')
    fs.mkdirSync(path.join(cwd, '.git')); fs.mkdirSync(path.join(cwd, 'src'))
    // Links to folders are junctions on Windows (no privilege needed). A dangling link has no folder to be a junction to, so it needs a real symlink.
    fs.symlinkSync(outside, path.join(cwd, 'link-out'), 'junction')
    fs.symlinkSync(path.join(cwd, '.git'), path.join(cwd, 'sneaky'), 'junction')
    if (canSymlink) fs.symlinkSync(path.join(outside, 'not-yet'), path.join(cwd, 'dangling'))
  })

  it('may write inside the checkout, including new files in new folders', () => {
    for (const f of ['a.txt', 'src/new/deep/b.ts', path.join(cwd, 'c'), '.gitignore']) expect(writableInCheckout(cwd, f), f).toBe(true)
  })

  it('may not write outside it, through a link out of it, into .git, or by a spelling pi rewrites', () => {
    for (const f of ['../x', '/etc/hosts', path.join(outside, 'x'), 'link-out/x', ...(canSymlink ? ['dangling'] : []), 'sneaky/hooks/pre-commit', '.git/config', 'src/.GIT/x', '~/x', '@/etc/hosts', 'file:///etc/hosts', 'a b', '', '.', undefined, 7]) {
      expect(writableInCheckout(cwd, f), String(f)).toBe(false)
    }
  })

  it('allows reading and in-checkout edits silently, and asks about everything else', async () => {
    const asked: string[] = []
    const state = newPiState()
    let decision: Decision = { allow: true }
    const approval = { ask: async (name: string) => { asked.push(name); return decision }, end: () => {} }
    for (const [tool, args] of [['read', { path: '/etc/hosts' }], ['grep', {}], ['find', {}], ['ls', {}], ['write', { path: 'a' }], ['edit', { path: 'a' }]] as const) {
      expect(await decideTool(cwd, tool, args, approval, state)).toBe('allow')
    }
    expect(asked).toEqual([])
    for (const [tool, args] of [['bash', { command: 'ls' }], ['write', { path: '../a' }], ['codemode', {}]] as const) await decideTool(cwd, tool, args, approval, state)
    expect(asked).toEqual(['Bash', 'Write', 'codemode'])
    decision = { allow: false, message: 'allow' } // a refusal worded like consent must still refuse
    expect(await decideTool(cwd, 'bash', { command: 'rm x' }, approval, state)).toBe('Declined.')
    expect(state.denials).toEqual([{ tool: 'Bash', detail: 'rm x' }])
  })

  it('lets the agent open the diff without asking, as the same tool the extension registers', async () => {
    expect(await decideTool(cwd, 'show_diff', {}, undefined, newPiState())).toBe('allow')
    const mod = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(GATE_SOURCE)}`)
    const tools: Record<string, any> = {}
    mod.default({ on: () => {}, registerTool: (t: any) => { tools[t.name] = t } })
    const notes: string[] = []
    const result = await tools.show_diff.execute('id', {}, undefined, undefined, { ui: { notify: (m: string) => notes.push(m) } })
    expect(notes).toEqual(['tuska-ui:show_diff'])
    expect(result.content[0].text).toMatch(/diff is now open/)
  })

  it('refuses what it would have to ask about when nothing can ask', async () => {
    expect(await decideTool(cwd, 'bash', { command: 'ls' }, undefined, newPiState())).toMatch(/refused/)
  })

  it('the extension blocks a call unless the answer is exactly `allow`', async () => {
    const mod = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(GATE_SOURCE)}`)
    const handlers: Record<string, any> = {}
    mod.default({ on: (n: string, f: any) => { handlers[n] = f }, registerTool: () => {} })
    const call = (answer: string | undefined) => handlers.tool_call({ toolName: 'bash', input: {} }, { ui: { select: async () => answer } })
    expect(await call('allow')).toBeUndefined()
    expect(await call('Not that')).toEqual({ block: true, reason: 'Not that' })
    expect(await call(undefined)).toMatchObject({ block: true }) // cancelled
  })
})

describe('how pi is started', () => {
  it('continues the conversation by the app’s own session id, loads the gate and distrusts the repository’s pi settings', () => {
    const a = piArgs(req(), '/gate.js')
    expect(a.slice(0, 7)).toEqual(['--mode', 'rpc', '--session-id', SESSION, '--no-approve', '--extension', '/gate.js'])
    expect(a[a.indexOf('--append-system-prompt') + 1]).toContain('task-meta')
    expect(a).not.toContain('--model')
    expect(a).not.toContain('--thinking')
    expect(piArgs(req({ model: 'x', effort: 'high' }), '/g').slice(-4)).toEqual(['--model', 'x', '--thinking', 'high'])
  })

  it('gets pi’s settings and provider keys, but no Claude subscription token or other services’ credentials', () => {
    const e = piEnv(5415, undefined, { PATH: '/bin', PI_CODING_AGENT_DIR: '/p', OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'a', ANTHROPIC_OAUTH_TOKEN: 't', CLAUDE_CODE_OAUTH_TOKEN: 'c', GITHUB_TOKEN: 'g', NPM_TOKEN: 'n' })
    expect(e).toMatchObject({ PI_CODING_AGENT_DIR: '/p', OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'a', PORT: '5415' })
    for (const k of ['ANTHROPIC_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN']) expect(e).not.toHaveProperty(k)
  })

  it('is found through PI_BIN, and accepted as a coding agent from the renderer', () => {
    expect(resolvePi({ PI_BIN: '/custom/pi' })).toBe('/custom/pi')
    const root = tmpDir('tuska-pi-send-')
    fs.mkdirSync(path.join(root, 'co'))
    expect(validateSend(root, { taskId: 't', cwd: path.join(root, 'co'), sessionId: SESSION, prompt: 'p', harness: 'pi' }).req.harness).toBe('pi')
  })
})

describe('PiBackend (with the fake pi)', () => {
  const saved = { bin: process.env.PI_BIN, mode: process.env.PI_FAKE_MODE }
  let cwd = ''
  let broker: ApprovalBroker
  let decision: Decision | undefined
  const asked: string[] = []

  beforeAll(() => {
    cwd = makeRepo()
    broker = new ApprovalBroker((r) => { asked.push(r.toolName); const d = decision; if (d) setTimeout(() => broker.respond(r.id, d), 5) })
  })
  afterEach(() => { process.env.PI_BIN = FAKE_PI; delete process.env.PI_FAKE_MODE; asked.length = 0; decision = undefined })
  beforeAll(() => { process.env.PI_BIN = FAKE_PI })
  afterAll(() => {
    for (const [k, v] of [['PI_BIN', saved.bin], ['PI_FAKE_MODE', saved.mode]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  })

  const gateDirs = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('tuska-pi-') && fs.existsSync(path.join(os.tmpdir(), f, 'tuska-gate.js')))
  // Folders left by earlier runs (one that was killed) are not this test's concern: only what a run here leaves behind is.
  const before = new Set<string>()
  beforeAll(() => gateDirs().forEach((d) => before.add(d)))
  const leftBehind = () => gateDirs().filter((d) => !before.has(d))

  /** Runs one prompt; `onEvent` may interrupt it. */
  function go(prompt: string, onEvent?: (e: AgentEvent, interrupt: () => void) => void, over: Record<string, unknown> = {}) {
    return new Promise<{ events: any[]; code: number | null; stderr: string }>((resolve) => {
      const events: any[] = []
      const run = new PiBackend().start(req({ cwd, prompt, ...over }), {
        taskId: 't', broker,
        emit: (e) => { events.push(e); onEvent?.(e, () => run.interrupt()) },
        exit: (code, stderr) => resolve({ events, code, stderr }),
      })
    })
  }
  const result = (events: any[]) => events.filter((e) => e.type === 'result')
  const texts = (events: any[]) => events.filter((e) => e.type === 'text').map((e) => e.text).join('\n')

  it('gives attached images to the model as part of the prompt', async () => {
    const images = [{ mediaType: 'image/png', data: Buffer.from('abc').toString('base64'), path: '/x/a.png', name: 'a.png' }]
    expect(texts((await go('look', undefined, { images })).events)).toContain('Saw 1 image(s): image image/png 3 bytes.')
    expect(texts((await go('look')).events)).not.toContain('Saw')
  })

  it('runs a prompt, then continues the same conversation, leaving nothing behind', async () => {
    const sessionId = '11111111-1111-1111-1111-111111111111'
    const first = await go('hello', undefined, { sessionId })
    expect(first.events[0]).toEqual({ type: 'session', model: 'fake/fake-model', cwd, toolCount: 0 })
    expect(texts(first.events)).toBe('Session was new. The request was: hello')
    expect(result(first.events)).toMatchObject([{ ok: true, costUsd: 0.01 }])
    expect(first).toMatchObject({ code: 0, stderr: '' }) // pi’s “creating a new session” notice is not an error
    expect(texts((await go('again', undefined, { sessionId })).events)).toContain('Session was resumed.')
    expect(leftBehind()).toEqual([])
  })

  it('passes a message to a working run as a steer, and takes none before it starts or after it ends', async () => {
    let run!: ReturnType<PiBackend['start']>
    let taken: Promise<boolean> | boolean | undefined
    const events: any[] = []
    let early: Promise<boolean> | boolean | undefined
    await new Promise<void>((resolve) => {
      run = new PiBackend().start(req({ cwd, prompt: 'slow' }), {
        taskId: 't', broker,
        emit: (e) => { events.push(e); if (e.type === 'text' && e.text === 'Waiting') taken = run.steer!('faster') },
        exit: () => resolve(),
      })
      early = run.steer!('too early')
    })
    expect([await early, await taken, await run.steer!('too late')]).toEqual([false, true, false])
    expect(texts(events)).toContain('Also heard: faster.')
  })

  it('splits pi’s output on line feeds only', async () => {
    expect(texts((await go('a b')).events)).toContain('a b')
  })

  it('asks before a command, and runs or refuses it as answered', async () => {
    decision = { allow: true }
    expect(texts((await go('run ls')).events)).toContain('The command was allowed.')
    decision = { allow: false }
    const refused = await go('run rm -r x')
    expect(texts(refused.events)).toContain('The command was refused.')
    expect(result(refused.events)[0].denials).toEqual([{ tool: 'Bash', detail: 'rm -r x' }])
    expect(asked).toEqual(['Bash', 'Bash'])
  })

  it('does not ask again about an action the task already allows, or about an edit in the checkout', async () => {
    const allowRules = [`Bash\n${JSON.stringify({ command: 'ls' })}`]
    expect(texts((await go('run ls', undefined, { allowRules })).events)).toContain('allowed')
    expect((await go('edit it')).events.find((e) => e.type === 'tool_end')).toMatchObject({ ok: true, patch: ['@@ -1,1 +1,1 @@', '-one', '+two'] })
    expect(asked).toEqual([])
  })

  it('turns the diff tool into a ui_request event, without an approval card or any text in the chat', async () => {
    const r = await go('show-diff')
    expect(r.events).toContainEqual({ type: 'ui_request', action: 'show_diff' })
    expect(texts(r.events)).toContain('show_diff ran.')
    expect(texts(r.events)).not.toContain('tuska-ui')
    expect(asked).toEqual([])
  })

  it('cancels a dialog from another extension rather than hanging on it', async () => {
    expect(texts((await go('dialog')).events)).toContain('The dialog got {"cancelled":true}.')
  })

  it('shows what one of pi’s own commands says, and finishes without a model run', async () => {
    const r = await go('/hello')
    expect(texts(r.events)).toBe('Hello from a pi command')
    expect(result(r.events)).toMatchObject([{ ok: true, turns: 0 }])
  })

  it('reports a model error, a refused prompt and a crash', async () => {
    expect(result((await go('fail')).events)).toMatchObject([{ ok: false, error: 'The model is unavailable' }])
    expect(result((await go('retry-ok')).events)).toMatchObject([{ ok: true }])
    expect(result((await go('refuse')).events)[0].error).toMatch(/^pi could not sign in/)
    const crashed = await go('crash')
    expect(crashed.code).toBe(2)
    expect(crashed.stderr).toBe('pi fell over\n')
  })

  it('never sends the prompt if the approval extension is not working', async () => {
    process.env.PI_FAKE_MODE = 'no-gate'
    const r = await go('run ls')
    expect(r.events).toMatchObject([{ type: 'result', ok: false, error: expect.stringContaining('approval extension did not load') }])
    process.env.PI_FAKE_MODE = 'bad-extension'
    expect(await go('run ls')).toMatchObject({ code: 1, events: [], stderr: expect.stringContaining('Failed to load extension') })
  })

  it('stops when interrupted: mid-reply, while waiting for approval, and if pi ignores it', async () => {
    const stopOn = (type: string) => (e: AgentEvent, interrupt: () => void) => { if (e.type === type) interrupt() }
    expect(result((await go('slow', stopOn('text'))).events)).toEqual([])
    const waiting = await go('run ls', (e, interrupt) => { if (e.type === 'tool_start') setTimeout(interrupt, 100) })
    expect(asked).toEqual(['Bash'])
    expect(texts(waiting.events)).toBe('')
    const stubborn = await go('ignore-stop', stopOn('text'))
    expect(stubborn.code).toBe(process.platform === 'win32' ? 1 : null) // killed: Windows has no signals to report
    expect(leftBehind()).toEqual([])
  }, 15000)

  it('knows whether pi is installed and has a model', async () => {
    expect(await new PiBackend().check()).toEqual({ ok: true })
    process.env.PI_FAKE_MODE = 'no-models'
    expect(await new PiBackend().check()).toEqual({ ok: false, problem: 'signed-out' })
    process.env.PI_BIN = '/nonexistent/pi'
    expect(await new PiBackend().check()).toEqual({ ok: false, problem: 'missing' })
    expect(await go('hi')).toMatchObject({ code: -1, stderr: PI_MISSING })
  })

  it('answers a one-shot prompt with no tools, and says why when it cannot', async () => {
    expect(await runHarnessText('pi', 'hello there', 'haiku', 'testing')).toBe('The request was: hello there')
    expect(await runHarnessText('pi', 'which args', 'haiku', 'testing')).toContain('--no-session --no-tools --no-mcp')
    await expect(runHarnessText('pi', 'please fail', 'haiku', 'testing')).rejects.toThrow('The model is unavailable')
    await expect(runHarnessText('pi', 'say nothing', 'haiku', 'testing')).rejects.toThrow('pi gave no answer')
    await expect(runHarnessText('pi', 'slow', 'haiku', 'summarizing', 200)).rejects.toThrow('Timed out summarizing')
    process.env.PI_BIN = '/nonexistent/pi'
    await expect(runHarnessText('pi', 'hi', 'haiku', 'testing')).rejects.toThrow(PI_MISSING)
  })
})
