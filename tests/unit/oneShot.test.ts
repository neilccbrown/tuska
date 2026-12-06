import { describe, expect, it } from 'vitest'
import { validateAiSearch } from '../../electron/aiSearch'
import { validateProgress } from '../../electron/progress'
import { validateSummarize } from '../../electron/summarize'
import type { CopilotClientLike, CopilotSdk, CopilotSessionLike } from '../../electron/backends/copilot'
import { codexAnswer, runCopilotText } from '../../electron/oneShot'

const jl = (...events: object[]) => events.map((e) => JSON.stringify(e)).join('\n')

describe('codexAnswer', () => {
  it('takes the last agent message', () => {
    expect(codexAnswer(jl({ type: 'thread.started' }, { type: 'item.completed', item: { type: 'agent_message', text: 'first' } }, { type: 'item.completed', item: { type: 'agent_message', text: ' second \n' } }, { type: 'turn.completed' }))).toEqual({ text: 'second' })
  })
  it('reports a failed turn, or a retry error when that is all there is', () => {
    expect(codexAnswer(jl({ type: 'error', message: 'Reconnecting' }, { type: 'turn.failed', error: { message: 'unavailable' } }))).toEqual({ error: 'unavailable' })
    expect(codexAnswer(jl({ type: 'error', message: 'Not logged in' }))).toEqual({ error: 'Not logged in' })
  })
  it('ignores non-JSON noise, empty replies and output with nothing in it', () => {
    expect(codexAnswer('warning: something\n' + jl({ type: 'item.completed', item: { type: 'agent_message', text: '   ' } }))).toEqual({ error: undefined })
    expect(codexAnswer('')).toEqual({ error: undefined })
  })
})

describe('the harness a search asks', () => {
  it('is the one named, and Claude when missing or unknown', () => {
    const base = { query: 'q', digest: 'd' }
    expect(validateAiSearch({ ...base, harness: 'codex' }).harness).toBe('codex')
    expect(validateAiSearch({ ...base, harness: 'copilot' }).harness).toBe('copilot')
    expect(validateAiSearch({ ...base, harness: 'nope' }).harness).toBe('claude')
    expect(validateAiSearch(base).harness).toBe('claude')
  })
})

describe('the harness the other one-shot calls ask', () => {
  it('is the one named for a progress check and a command summary, Claude otherwise', () => {
    expect(validateProgress({ context: 'c', elapsedSeconds: 1, harness: 'codex' }).harness).toBe('codex')
    expect(validateProgress({ context: 'c', elapsedSeconds: 1 }).harness).toBe('claude')
    expect(validateSummarize({ command: 'ls', harness: 'copilot' }).harness).toBe('copilot')
    expect(validateSummarize({ command: 'ls', harness: 'bogus' }).harness).toBe('claude')
  })
})

describe('runCopilotText', () => {
  function fakeSdk(events: { type: string; data?: any }[], opts: { authed?: boolean; log?: string[] } = {}): CopilotSdk {
    const log = opts.log ?? []
    let handler: (e: { type: string; data?: any }) => void = () => {}
    const session: CopilotSessionLike = {
      on: (h) => { handler = h; return () => {} },
      send: async () => { queueMicrotask(() => events.forEach(handler)) },
      abort: async () => {},
      disconnect: async () => { log.push('disconnect') },
    }
    const client: CopilotClientLike = {
      start: async () => { log.push('start') },
      stop: async () => { log.push('stop') },
      getAuthStatus: async () => ({ isAuthenticated: opts.authed ?? true, statusMessage: 'sign in please' }),
      createSession: async (o) => { log.push(`session:${JSON.stringify((o as any).tools)}`); return session },
      resumeSession: async () => session,
    }
    return { CopilotClient: function () { return client } as unknown as CopilotSdk['CopilotClient'], RuntimeConnection: { forSpawnedStdio: () => ({}) } }
  }

  it('returns the assistant message at idle, with no tools, and stops the runtime', async () => {
    const log: string[] = []
    const answer = await runCopilotText('p', 'searching', 1000, async () => fakeSdk([{ type: 'assistant.message', data: { content: ' 1.0 | yes ' } }, { type: 'session.idle' }], { log }))
    expect(answer).toBe('1.0 | yes')
    expect(log).toEqual(['start', 'session:{"availableTools":[]}', 'disconnect', 'stop'])
  })
  it('fails with the session error, or says there was no answer', async () => {
    await expect(runCopilotText('p', 's', 1000, async () => fakeSdk([{ type: 'session.error', data: { message: 'rate limited' } }, { type: 'session.idle' }]))).rejects.toThrow('rate limited')
    await expect(runCopilotText('p', 's', 1000, async () => fakeSdk([{ type: 'session.idle' }]))).rejects.toThrow('no answer')
  })
  it('refuses when not signed in, still stopping the runtime', async () => {
    const log: string[] = []
    await expect(runCopilotText('p', 's', 1000, async () => fakeSdk([], { authed: false, log }))).rejects.toThrow(/not signed in.*sign in please/)
    expect(log).toEqual(['start', 'stop'])
  })
  it('times out when the session never goes idle', async () => {
    await expect(runCopilotText('p', 'searching', 30, async () => fakeSdk([]))).rejects.toThrow('Timed out searching')
  })
})
