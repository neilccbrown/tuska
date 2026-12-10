import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AgentRunner, cloneRepo, validateSend } from '../../electron/agent'
import { scriptBin } from '../scriptBin'
import { makeRepo, tmpDir } from './helpers'

const FAKE_CLAUDE = scriptBin(path.resolve('tests/fixtures/fake-claude.mjs'))
const GUARD = path.resolve('electron/port-guard.cjs')
let origin: string, root: string, cwd: string
const savedPort = { PORT: process.env.PORT, TUSKA_PORT: process.env.TUSKA_PORT, NODE_OPTIONS: process.env.NODE_OPTIONS }

beforeAll(async () => {
  origin = makeRepo(); root = tmpDir('tuska-devport-'); process.env.CLAUDE_BIN = FAKE_CLAUDE
  delete process.env.PORT; delete process.env.TUSKA_PORT; delete process.env.NODE_OPTIONS // so "unset" means unset
  cwd = await cloneRepo(root, 't1', `file://${origin}`)
})
afterAll(() => {
  for (const [k, v] of Object.entries(savedPort)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  fs.rmSync(origin, { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true })
})

const SESSION = '123e4567-e89b-42d3-a456-426614174000'
/** `guard`: the port guard's path, or null for an agent runner configured without one. */
async function report(req: { devPort?: number }, guard: string | null = GUARD) {
  return new Promise<string>((resolve) => {
    let text = ''
    const runner = new AgentRunner((_id, ev: any) => {
      if (ev.type === 'text') text += ev.text
      if (ev.type === 'process_exit') resolve(text)
    }, undefined, { portGuardPath: guard ?? undefined })
    runner.send('t', { cwd, sessionId: SESSION, resume: false, prompt: 'which port are we on', ...req })
  })
}

describe('giving the agent its dev-server port', () => {
  it('sets PORT and TUSKA_PORT, loads the port guard, and explains it in the system prompt', async () => {
    const text = await report({ devPort: 5412 })
    expect(text).toContain('PORT=5412 TUSKA_PORT=5412 guard=loaded note=own dev-server port: 5412')
  })
  it('gives a task without a port nothing at all: no variables, no guard, no extra instructions', async () => {
    expect(await report({})).toContain('PORT=unset TUSKA_PORT=unset guard=absent note=absent')
  })
  it('still sets the port variables if the guard file is missing, but does not load a guard that is not there', async () => {
    expect(await report({ devPort: 5412 }, '/nonexistent/port-guard.cjs')).toContain('PORT=5412 TUSKA_PORT=5412 guard=absent note=own dev-server port: 5412')
    expect(await report({ devPort: 5412 }, null)).toContain('guard=absent')
  })
})

describe('validating the port from the renderer', () => {
  const base = () => ({ taskId: 'a', cwd, sessionId: SESSION, prompt: 'x' })
  it('accepts a normal port, or none', () => {
    expect(validateSend(root, { ...base(), devPort: 5412 }).req.devPort).toBe(5412)
    expect(validateSend(root, base()).req.devPort).toBeUndefined()
    expect(validateSend(root, { ...base(), devPort: null }).req.devPort).toBeUndefined()
  })
  it.each([[80], [1023], [65536], [5412.5], ['5412'], [NaN], [-1], [{}]])('rejects %j', (bad) => {
    expect(() => validateSend(root, { ...base(), devPort: bad })).toThrow('Invalid dev port')
  })
})

describe('verification setting', () => {
  const base = () => ({ taskId: 't1', cwd, sessionId: SESSION, resume: false, prompt: 'hi' })
  it('validateSend passes false and custom wording through, and leaves it out when absent', () => {
    expect(validateSend(root, { ...base(), verification: false }).req.verification).toBe(false)
    expect(validateSend(root, { ...base(), verification: 'My wording' }).req.verification).toBe('My wording')
    expect('verification' in validateSend(root, base()).req).toBe(false)
    expect('verification' in validateSend(root, { ...base(), verification: null }).req).toBe(false)
  })
  it('rejects anything else, and over-long text', () => {
    for (const bad of [true, 5, {}, 'x'.repeat(20001)]) expect(() => validateSend(root, { ...base(), verification: bad })).toThrow('Invalid verification setting')
  })
})

describe('extra instructions', () => {
  it('validateSend trims them, drops blanks and rejects non-strings', () => {
    const base = () => ({ taskId: 't1', cwd, sessionId: SESSION, resume: false, prompt: 'hi' })
    expect(validateSend(root, { ...base(), extraInstructions: '  Be terse. ' }).req.extraInstructions).toBe('Be terse.')
    expect(validateSend(root, { ...base(), extraInstructions: '  ' }).req.extraInstructions).toBeUndefined()
    expect(validateSend(root, base()).req.extraInstructions).toBeUndefined()
    expect(() => validateSend(root, { ...base(), extraInstructions: 5 })).toThrow('Invalid extra instructions')
  })
})

describe('validating model and effort from the renderer', () => {
  const base = () => ({ taskId: 'a', cwd, sessionId: SESSION, prompt: 'x' })
  it('accepts a model alias and effort level, or none', () => {
    const v = validateSend(root, { ...base(), model: 'opus', effort: 'xhigh' }).req
    expect([v.model, v.effort]).toEqual(['opus', 'xhigh'])
    const none = validateSend(root, { ...base(), model: '', effort: '' }).req
    expect([none.model, none.effort]).toEqual([undefined, undefined])
  })
  it('rejects values that could be taken for flags or are unknown', () => {
    expect(() => validateSend(root, { ...base(), model: '--dangerous' })).toThrow('Invalid model')
    expect(() => validateSend(root, { ...base(), effort: 'extreme' })).toThrow('Invalid effort level')
  })
})
