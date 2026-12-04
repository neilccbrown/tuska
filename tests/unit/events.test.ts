import { describe, expect, it } from 'vitest'
import { applyAgentEvent, extractEffortEstimate, extractTaskMeta, provisionalTitle, splitVerification, summarizeInput } from '../../src/model/events'
import { makeTask, tools } from './helpers'

const toolUse = (id: string, name: string, input: object, parent?: string) => ({ type: 'assistant', parent_tool_use_id: parent ?? null, message: { content: [{ type: 'tool_use', id, name, input }] } })
const toolResult = (id: string, content: unknown, extra: object = {}) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }] } })

describe('applyAgentEvent', () => {
  it('turns a realistic stream into typed items and ends awaiting input', () => {
    const task = makeTask()
    const stream = [
      { type: 'system', subtype: 'init', model: 'm', tools: ['a', 'b'], cwd: '/c' },
      toolUse('1', 'Read', { file_path: '/c/README.md' }),
      toolResult('1', '1\thello'),
      toolUse('2', 'Edit', { file_path: '/c/README.md', old_string: 'hello', new_string: 'goodbye' }),
      { ...toolResult('2', 'updated'), tool_use_result: { structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-hello', '+goodbye'] }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.\n\n## Verification\nRead it back.' }] } },
      { type: 'result', is_error: false, duration_ms: 5, num_turns: 2, total_cost_usd: 0.5, permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'rm x' } }] },
    ]
    stream.forEach((e) => applyAgentEvent(task, e))

    expect(task.messages.map((m) => m.kind)).toEqual(['session', 'tool', 'tool', 'assistant', 'verification', 'summary'])
    expect(task.status).toBe('awaiting-input')
    expect(task.sessionStarted).toBe(true)
    const [read, edit] = tools(task)
    expect(read).toMatchObject({ name: 'Read', status: 'ok', output: '1\thello' })
    expect(edit.patch).toEqual(['@@ -1,1 +1,1 @@', '-hello', '+goodbye'])
    const summary = task.messages.at(-1)
    expect(summary).toMatchObject({ kind: 'summary', denials: [{ tool: 'Bash', detail: 'rm x' }] })
  })

  it('marks a tool as failed when its result is an error', () => {
    const task = makeTask()
    applyAgentEvent(task, toolUse('1', 'Bash', { command: 'x' }))
    applyAgentEvent(task, toolResult('1', 'denied', { is_error: true }))
    expect(tools(task)[0].status).toBe('error')
  })

  it('accepts tool results given as content blocks, and truncates huge output', () => {
    const task = makeTask()
    applyAgentEvent(task, toolUse('1', 'Bash', { command: 'x' }))
    applyAgentEvent(task, toolResult('1', [{ type: 'text', text: 'a'.repeat(30000) }]))
    const out = tools(task)[0].output!
    expect(out.length).toBeLessThan(21000)
    expect(out).toContain('more characters')
  })

  it('only trusts the structured patch when a result is unambiguous', () => {
    const task = makeTask()
    applyAgentEvent(task, toolUse('1', 'Edit', {}))
    applyAgentEvent(task, toolUse('2', 'Edit', {}))
    applyAgentEvent(task, {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: '1', content: 'a' }, { type: 'tool_result', tool_use_id: '2', content: 'b' }] },
      tool_use_result: { structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-x'] }] },
    })
    expect(tools(task).every((t) => t.patch === undefined)).toBe(true)
  })

  it('records the session item once per model, not on every prompt', () => {
    const task = makeTask()
    const init = (model: string) => ({ type: 'system', subtype: 'init', model, tools: [] })
    applyAgentEvent(task, init('a')); applyAgentEvent(task, init('a')); applyAgentEvent(task, init('b'))
    expect(task.messages.filter((m) => m.kind === 'session')).toHaveLength(2)
  })

  it('records sub-agent tool calls with their parent', () => {
    const task = makeTask()
    applyAgentEvent(task, toolUse('1', 'Read', {}, 'parent-1'))
    expect(tools(task)[0].parentId).toBe('parent-1')
  })

  it('treats an error result as a failure', () => {
    const task = makeTask()
    applyAgentEvent(task, { type: 'result', is_error: true, result: 'boom', total_cost_usd: 0 })
    expect(task.status).toBe('error')
    expect(task.messages.at(-1)).toEqual({ kind: 'error', text: 'boom' })
  })

  it('reports a process that died without a result, but not a clean exit after one', () => {
    const died = makeTask()
    applyAgentEvent(died, { type: 'process_exit', code: 1, stderr: 'it broke' })
    expect(died.status).toBe('error')
    expect(died.messages.at(-1)).toEqual({ kind: 'error', text: 'it broke' })

    const fine = makeTask()
    applyAgentEvent(fine, { type: 'result', is_error: false, total_cost_usd: 0 })
    applyAgentEvent(fine, { type: 'process_exit', code: 0, stderr: '' })
    expect(fine.status).toBe('awaiting-input')
    expect(fine.messages.some((m) => m.kind === 'error')).toBe(false)
  })

  it('does not treat process_exit as proof the session exists', () => {
    const task = makeTask()
    applyAgentEvent(task, { type: 'process_exit', code: 1, stderr: 'x' })
    expect(task.sessionStarted).toBe(false)
  })
})

describe('per-prompt cost', () => {
  const result = (total: number, perPrompt?: number) => ({
    type: 'result', is_error: false, total_cost_usd: total,
    model_usage_since_last_result: perPrompt === undefined ? undefined : { m: { costUSD: perPrompt, inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 } },
  })
  const costs = (t: ReturnType<typeof makeTask>) => t.messages.flatMap((m) => (m.kind === 'summary' ? [m.costUsd] : []))

  it("uses the per-prompt figure rather than Claude's cumulative total", () => {
    const task = makeTask()
    ;[0.1, 0.1, 0.1].forEach((c, i) => applyAgentEvent(task, result(0.1 * (i + 1), c)))
    expect(costs(task)).toEqual([0.1, 0.1, 0.1])
    expect(task.messages.at(-1)).toMatchObject({ tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } })
  })

  it('falls back to differencing totals when the per-prompt field is missing', () => {
    const task = makeTask()
    ;[0.03, 0.07, 0.08].forEach((t) => applyAgentEvent(task, result(t)))
    expect(costs(task).map((c) => +c.toFixed(2))).toEqual([0.03, 0.04, 0.01])
  })
})

describe('splitVerification', () => {
  it('leaves text without a section alone', () => {
    expect(splitVerification('No section here')).toEqual({ body: 'No section here' })
  })
  it('splits at the heading', () => {
    expect(splitVerification('Did it.\n\n## Verification\nRan `ls`.\n- a')).toEqual({ body: 'Did it.', verification: 'Ran `ls`.\n- a' })
  })
  it.each(['### **Verification:**', '# Verification', '## **Verification**', '## verification:'])('accepts the heading %s', (h) => {
    expect(splitVerification(`x\n${h}\nyes`).verification).toBe('yes')
  })
  it('does not treat prose mentioning verification as a heading', () => {
    expect(splitVerification('The Verification step is fine\nnot a heading').verification).toBeUndefined()
  })
  it('uses the last heading', () => {
    expect(splitVerification('## Verification\nfirst\n\n## Verification\nsecond').verification).toBe('second')
  })
})

describe('summarizeInput', () => {
  it('picks the most descriptive field', () => {
    expect(summarizeInput({ command: 'ls', file_path: '/x' })).toBe('ls')
    expect(summarizeInput({ file_path: '/x' })).toBe('/x')
    expect(summarizeInput(undefined)).toBe('')
  })
})

describe('extractTaskMeta', () => {
  const block = (o: object) => `<task-meta>${JSON.stringify(o)}</task-meta>`
  it('returns the text unchanged when there is no block', () => {
    expect(extractTaskMeta('Just text')).toEqual({ text: 'Just text', meta: undefined })
  })
  it('strips the block and returns its fields', () => {
    const r = extractTaskMeta(`Done.\n\n## Verification\nok\n\n${block({ state: 'resolved', title: 'Fix login', description: 'Stop the redirect.' })}`)
    expect(r.text).toBe('Done.\n\n## Verification\nok')
    expect(r.meta).toEqual({ state: 'resolved', title: 'Fix login', description: 'Stop the redirect.' })
  })
  it('accepts each state and ignores unknown ones', () => {
    for (const s of ['resolved', 'needs-input', 'incomplete']) expect(extractTaskMeta(block({ state: s })).meta?.state).toBe(s)
    expect(extractTaskMeta(block({ state: 'finished' })).meta?.state).toBeUndefined()
  })
  it('a prose mention of the tag does not swallow the text up to the real block (regression)', () => {
    const prose = 'Mention <task-meta> in passing, then more text about the Verification and so on.'
    const real = '## Verification\nran tests\n\n<task-meta>{"state":"resolved"}</task-meta>'
    const r2 = extractTaskMeta(`${prose}\n\n${real}`)
    expect(r2.meta?.state).toBe('resolved')
    expect(r2.text).toBe(`${prose}\n\n## Verification\nran tests`)
  })
  it('keeps text when a reply only mentions the tag and has no real block', () => {
    expect(extractTaskMeta('Use the <task-meta> line.').text).toBe('Use the <task-meta> line.')
  })
  it('drops a malformed block without leaking it into the text', () => {
    const r = extractTaskMeta('Hello <task-meta>{not json</task-meta> there')
    expect(r.text).toBe('Hello  there')
    expect(r.meta).toBeUndefined()
  })
  it('uses the last valid block and trims and caps field lengths', () => {
    const r = extractTaskMeta(`${block({ state: 'incomplete' })}\n${block({ state: 'resolved', title: '  padded  ', description: 'x'.repeat(900) })}`)
    expect(r.meta?.state).toBe('resolved')
    expect(r.meta?.title).toBe('padded')
    expect(r.meta?.description).toHaveLength(600)
  })
  it('ignores non-string and blank fields', () => {
    expect(extractTaskMeta(block({ state: 'resolved', title: 7, description: '   ' })).meta).toEqual({ state: 'resolved', title: undefined, description: undefined })
  })
  it('leaves an unterminated tag alone', () => {
    expect(extractTaskMeta('a <task-meta>{"state":"resolved"}').text).toContain('<task-meta>')
  })
})

describe('task completion and description from the agent', () => {
  const reply = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
  const result = { type: 'result', is_error: false, total_cost_usd: 0 }
  const meta = (o: object) => `<task-meta>${JSON.stringify(o)}</task-meta>`

  it('marks the task done when the agent reports it resolved, and hides the block', () => {
    const task = makeTask()
    applyAgentEvent(task, reply(`All fixed.\n\n## Verification\nRan tests.\n\n${meta({ state: 'resolved', title: 'Fix login', description: 'Stop the redirect.' })}`))
    applyAgentEvent(task, result)
    expect(task.status).toBe('done')
    expect(task).toMatchObject({ title: 'Fix login', description: 'Stop the redirect.' })
    expect(task.reportedState).toBeUndefined() // consumed
    const shown = JSON.stringify(task.messages)
    expect(shown).not.toContain('task-meta')
    expect(task.messages.map((m) => m.kind)).toContain('verification')
  })
  it.each(['needs-input', 'incomplete'])('leaves the task awaiting input when the agent reports %s', (state) => {
    const task = makeTask()
    applyAgentEvent(task, reply(`Question?\n${meta({ state })}`))
    applyAgentEvent(task, result)
    expect(task.status).toBe('awaiting-input')
  })
  it('falls back to awaiting input when the agent reports nothing', () => {
    const task = makeTask()
    applyAgentEvent(task, reply('No block here'))
    applyAgentEvent(task, result)
    expect(task.status).toBe('awaiting-input')
  })
  it('does not mark a failed run done, even if it reported resolved first', () => {
    const task = makeTask()
    applyAgentEvent(task, reply(meta({ state: 'resolved' })))
    applyAgentEvent(task, { type: 'result', is_error: true, result: 'boom', total_cost_usd: 0 })
    expect(task.status).toBe('error')
  })
  it('does not carry a previous reply’s state over; a later reply can reopen the task', () => {
    const task = makeTask()
    applyAgentEvent(task, reply(meta({ state: 'resolved', title: 'Original' })))
    applyAgentEvent(task, result)
    expect(task.status).toBe('done')
    applyAgentEvent(task, reply(meta({ state: 'needs-input' }))) // follow-up omits title: keep the old one
    applyAgentEvent(task, result)
    expect(task.status).toBe('awaiting-input')
    expect(task.title).toBe('Original')
  })
  it('keeps a reply that is only a meta block from producing an empty message', () => {
    const task = makeTask()
    applyAgentEvent(task, reply(meta({ state: 'resolved' })))
    expect(task.messages).toEqual([])
  })
})

describe('provisionalTitle', () => {
  it('uses short prompts as they are', () => expect(provisionalTitle('Fix the login bug')).toBe('Fix the login bug'))
  it('uses only the first line', () => expect(provisionalTitle('First line\nsecond line')).toBe('First line'))
  it('shortens long prompts at a word boundary', () => {
    const t = provisionalTitle('Please investigate why the nightly build intermittently fails on the Windows runner')
    expect(t.endsWith('…')).toBe(true)
    expect(t.length).toBeLessThanOrEqual(41)
    expect(t).not.toMatch(/\s…$/)
  })
  it('copes with a single enormous word', () => expect(provisionalTitle('x'.repeat(200)).length).toBeLessThanOrEqual(41))
})

describe('approval requests', () => {
  const request = { type: 'approval_request', id: 'a1', toolName: 'Bash', input: { command: 'gh issue view 1' }, key: 'Bash\n{}' }
  it('adds a pending approval and pauses the task as awaiting input', () => {
    const task = makeTask({ status: 'running' })
    applyAgentEvent(task, request)
    expect(task.messages).toEqual([{ kind: 'approval', id: 'a1', toolName: 'Bash', input: { command: 'gh issue view 1' }, key: 'Bash\n{}', state: 'pending' }])
    expect(task.status).toBe('awaiting-input')
  })
  it('cancels a question left unanswered when the process exits', () => {
    const task = makeTask({ status: 'running' })
    applyAgentEvent(task, request)
    applyAgentEvent(task, { type: 'process_exit', code: 0, stderr: '' })
    expect(task.messages[0]).toMatchObject({ kind: 'approval', state: 'cancelled' })
  })
  it('leaves an answered approval alone when the process exits', () => {
    const task = makeTask({ status: 'running' })
    applyAgentEvent(task, request)
    ;(task.messages[0] as any).state = 'allowed'
    applyAgentEvent(task, { type: 'process_exit', code: 0, stderr: '' })
    expect(task.messages[0]).toMatchObject({ state: 'allowed' })
  })
})

describe('an interrupted run', () => {
  it('is not a failure: the task waits for the next prompt and its unfinished tool calls are closed', () => {
    const t = makeTask()
    t.status = 'running'
    t.messages.push({ kind: 'tool', id: 'a', name: 'Bash', input: { command: 'sleep 99' }, status: 'running' })
    t.messages.push({ kind: 'note', label: 'Progress', text: '', pending: true })
    applyAgentEvent(t, { type: 'process_exit', code: null, stderr: '', interrupted: true })
    expect(t.status).toBe('awaiting-input')
    expect(t.messages.some((m) => m.kind === 'error')).toBe(false)
    expect(t.messages.find((m) => m.kind === 'tool')).toMatchObject({ status: 'error' })
    expect(t.messages.find((m) => m.kind === 'note' && m.label === 'Progress')).toMatchObject({ pending: false })
    expect(t.messages[t.messages.length - 1]).toMatchObject({ kind: 'note', label: 'Interrupted' })
  })
})

describe('effort estimate', () => {
  const est = (o: unknown) => `<effort-estimate>${typeof o === 'string' ? o : JSON.stringify(o)}</effort-estimate>`
  const reply = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } })

  it('extracts the estimate and strips the block', () => {
    const r = extractEffortEstimate(`${est({ duration: 'long', reason: ' big refactor ' })}\n\nOn it.`)
    expect(r).toEqual({ text: 'On it.', estimate: { duration: 'long', reason: 'big refactor' } })
  })
  it('ignores unknown durations and malformed JSON, but still strips them', () => {
    expect(extractEffortEstimate(est({ duration: 'forever' }))).toEqual({ text: '', estimate: undefined })
    expect(extractEffortEstimate(`a ${est('{nope')} b`).estimate).toBeUndefined()
  })
  it('is stored on the task and never shown in the transcript', () => {
    const task = makeTask()
    applyAgentEvent(task, reply(est({ duration: 'medium', reason: 'few files' })))
    expect(task.effortEstimate).toEqual({ duration: 'medium', reason: 'few files' })
    expect(task.messages).toEqual([]) // a reply of only the estimate adds no chat item
    applyAgentEvent(task, reply(`${est({ duration: 'long' })}\nWorking.`))
    expect(task.effortEstimate?.duration).toBe('long')
    expect(JSON.stringify(task.messages)).not.toContain('effort-estimate')
    expect(task.messages).toMatchObject([{ kind: 'assistant', text: 'Working.' }])
  })
})

describe('friendlyAgentError', () => {
  it('explains a missing claude binary and a signed-out CLI, and leaves other errors alone', async () => {
    const { friendlyAgentError } = await import('../../src/model/events')
    expect(friendlyAgentError('spawn claude ENOENT')).toMatch(/Install Claude Code[\s\S]*spawn claude ENOENT/)
    expect(friendlyAgentError('Invalid API key · Please run /login')).toMatch(/not signed in/)
    expect(friendlyAgentError('Something else broke')).toBe('Something else broke')
  })
})
