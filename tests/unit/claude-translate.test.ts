import { describe, expect, it } from 'vitest'
import { translateClaudeEvent } from '../../electron/backends/claude'

describe('translateClaudeEvent', () => {
  it('turns the init event into a session event, with the command lists the interface filters', () => {
    expect(translateClaudeEvent({
      type: 'system', subtype: 'init', model: 'm', cwd: '/c', tools: ['a', 'b'], permissionMode: 'auto', default_effort: 'high',
      slash_commands: ['model', 'doctor'], terminal_slash_commands: ['doctor'], command_descriptions: { model: 'x' },
    })).toEqual([{
      type: 'session', model: 'm', cwd: '/c', toolCount: 2, permissionMode: 'auto', defaultEffort: 'high',
      commands: { names: ['model', 'doctor'], hidden: ['doctor'], descriptions: { model: 'x' } },
    }])
  })
  it('leaves commands out when the init event lists none, and ignores other system events', () => {
    expect(translateClaudeEvent({ type: 'system', subtype: 'init' })[0]).toMatchObject({ model: '', toolCount: 0, commands: undefined })
    expect(translateClaudeEvent({ type: 'system', subtype: 'hook_started' })).toEqual([])
  })

  it('turns a prompt suggestion into a suggestion event, ignoring empty or malformed ones', () => {
    expect(translateClaudeEvent({ type: 'prompt_suggestion', suggestion: ' run the tests ' })).toEqual([{ type: 'suggestion', text: 'run the tests' }])
    for (const suggestion of ['', '   ', 7, undefined]) expect(translateClaudeEvent({ type: 'prompt_suggestion', suggestion })).toEqual([])
  })

  it('reads both usage windows from a real-shaped rate_limit_event, or one, or none', () => {
    const both = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.62, resetsAt: 9, status: 'allowed' }, seven_day: { utilization: 0.32, resetsAt: 99 } } } }
    expect(translateClaudeEvent(both)).toEqual([{ type: 'quota', fiveHour: { utilization: 0.62, resetsAt: 9 }, sevenDay: { utilization: 0.32, resetsAt: 99 } }])
    expect(translateClaudeEvent({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 9 } } } })).toEqual([{ type: 'quota', fiveHour: { utilization: 0.1, resetsAt: 9 }, sevenDay: undefined }])
    expect(translateClaudeEvent({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 'x', resetsAt: 1 } } } })).toEqual([])
    expect(translateClaudeEvent({ type: 'rate_limit_event' })).toEqual([])
  })

  it('splits an assistant message into its blocks, carrying the parent tool id, and skips empty ones', () => {
    const evs = translateClaudeEvent({ type: 'assistant', parent_tool_use_id: 'p', message: { content: [
      { type: 'thinking', thinking: 'hm' }, { type: 'text', text: '  ' }, { type: 'text', text: 'hi' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
    ] } })
    expect(evs).toEqual([
      { type: 'thinking', text: 'hm', parentId: 'p' },
      { type: 'text', text: 'hi', parentId: 'p' },
      { type: 'tool_start', id: 't1', name: 'Bash', input: { command: 'ls' }, parentId: 'p' },
    ])
  })

  it('turns tool results into tool_end events, with a diff only when there is a single result', () => {
    const patch = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }]
    const one = translateClaudeEvent({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'ok' }] }] }, tool_use_result: { structuredPatch: patch } })
    expect(one).toEqual([{ type: 'tool_end', id: 't', ok: true, output: 'ok', patch: ['@@ -1,1 +1,1 @@', '-a', '+b'] }])
    const two = translateClaudeEvent({ type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'a', content: 'x', is_error: true }, { type: 'tool_result', tool_use_id: 'b', content: 'y' },
    ] }, tool_use_result: { structuredPatch: patch } })
    expect(two).toEqual([
      { type: 'tool_end', id: 'a', ok: false, output: 'x', patch: undefined },
      { type: 'tool_end', id: 'b', ok: true, output: 'y', patch: undefined },
    ])
  })
  it('truncates huge tool output', () => {
    const [e] = translateClaudeEvent({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'a'.repeat(30000) }] } })
    expect((e as { output: string }).output).toMatch(/… \(10000 more characters\)$/)
  })

  it('reports the per-prompt cost and tokens apart from the running total', () => {
    const [r] = translateClaudeEvent({
      type: 'result', is_error: false, duration_ms: 5, num_turns: 2, total_cost_usd: 0.5,
      model_usage_since_last_result: { m: { costUSD: 0.1, inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 } },
      permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'rm x' } }],
    })
    expect(r).toEqual({
      type: 'result', ok: true, durationMs: 5, turns: 2, costUsd: 0.1, totalCostUsd: 0.5,
      tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, denials: [{ tool: 'Bash', detail: 'rm x' }], error: undefined,
    })
  })
  it('carries the failure text of an error result, and has no cost when none was reported', () => {
    expect(translateClaudeEvent({ type: 'result', is_error: true, result: 'boom' })[0]).toMatchObject({ ok: false, error: 'boom', costUsd: undefined, totalCostUsd: undefined, denials: [] })
    expect(translateClaudeEvent({ type: 'result', is_error: true })[0]).toMatchObject({ error: 'The agent reported an error' })
  })

  it('ignores events it has no use for', () => {
    for (const e of [null, undefined, {}, { type: 'stream_event' }, { type: 'user', message: { content: 'plain' } }]) expect(translateClaudeEvent(e)).toEqual([])
  })
})
