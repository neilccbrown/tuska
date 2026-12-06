import { describe, expect, it } from 'vitest'
import { progressContext } from '../../src/model/progress'
import type { ChatMessage } from '../../src/model/types'
import { makeTask } from './helpers'

const tool = (id: string, over: Partial<Extract<ChatMessage, { kind: 'tool' }>> = {}): ChatMessage => ({ kind: 'tool', id, name: 'Bash', input: { command: `cmd ${id}` }, status: 'ok', ...over })

describe('progressContext', () => {
  it('says so when nothing visible has happened', () => {
    const text = progressContext(makeTask({ messages: [{ kind: 'user', text: 'do it' }] }))
    expect(text).toContain('REQUEST: do it')
    expect(text).toContain('(the agent has not done anything visible yet)')
    expect(text).toContain('No tool call is running at this moment')
  })

  it('uses the latest request, and labels each step by its status', () => {
    const text = progressContext(makeTask({
      messages: [
        { kind: 'user', text: 'first ask' },
        { kind: 'assistant', text: 'on it' },
        tool('a', { output: 'fine' }),
        tool('b', { status: 'error', output: 'boom' }),
        { kind: 'user', text: 'second ask' },
        tool('c', { status: 'running', output: 'ignored while running' }),
      ],
    }))
    expect(text).toContain('REQUEST: second ask')
    expect(text).not.toContain('first ask')
    expect(text).toContain('SAID: on it')
    expect(text).toContain('DONE: Bash cmd a -> fine')
    expect(text).toContain('FAILED: Bash cmd b -> boom')
    expect(text).toContain('RUNNING: Bash cmd c')
    expect(text).not.toContain('ignored while running')
    expect(text).toContain('1 tool call(s) are running now.')
  })

  it('leaves out sub-agent tool calls and reports a pending approval', () => {
    const text = progressContext(makeTask({
      messages: [
        tool('inner', { parentId: 'outer' }),
        { kind: 'approval', id: 'p', toolName: 'Bash', input: { command: 'rm x' }, key: 'k', state: 'pending' },
        { kind: 'approval', id: 'q', toolName: 'Bash', input: { command: 'ls' }, key: 'k2', state: 'allowed' },
      ],
    }))
    expect(text).not.toContain('cmd inner')
    expect(text).toContain('WAITING FOR THE USER TO APPROVE: Bash rm x')
    expect(text).not.toContain('Bash ls')
  })

  it('keeps only the most recent steps and says how many were dropped', () => {
    const messages: ChatMessage[] = Array.from({ length: 10 }, (_, i) => tool(String(i)))
    const text = progressContext(makeTask({ messages }), Date.now(), 3)
    expect(text).toContain('(7 earlier steps omitted)')
    expect(text).not.toContain('cmd 6')
    for (const i of [7, 8, 9]) expect(text).toContain(`cmd ${i}`)
  })

  it('collapses whitespace and clips long text', () => {
    const text = progressContext(makeTask({ messages: [{ kind: 'assistant', text: `a\n\n  b ${'x'.repeat(400)}` }] }))
    const said = text.split('\n').find((l) => l.startsWith('SAID:'))!
    expect(said.startsWith('SAID: a b x')).toBe(true)
    expect(said.endsWith('…')).toBe(true)
    expect(said.length).toBe('SAID: '.length + 300 + 1)
  })

  it('reports how long the run has been going, never negative', () => {
    expect(progressContext(makeTask({ runStartedAt: 10_000 }), 75_400)).toContain('The run started 65 seconds ago.')
    expect(progressContext(makeTask({ runStartedAt: 90_000 }), 75_400)).toContain('The run started 0 seconds ago.')
    expect(progressContext(makeTask())).not.toContain('The run started')
  })
})
