import type { Task } from '../../src/model/types'
import { describe, expect, it } from 'vitest'
import { applyAgentEvent, extractEffortEstimate, extractReviewComments, extractTaskMeta, provisionalTitle, splitVerification, summarizeInput } from '../../src/model/events'
import { translateClaudeEvent } from '../../electron/backends/claude'
import { makeTask, tools } from './helpers'

/** Feeds a raw Claude stream event through the Claude translator into the interface, as the backend and store do. The host's own events pass straight through. */
const apply = (task: Parameters<typeof applyAgentEvent>[0], raw: any) =>
  (['process_exit', 'approval_request'].includes(raw?.type) ? [raw] : translateClaudeEvent(raw)).forEach((e) => applyAgentEvent(task, e))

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
    stream.forEach((e) => apply(task, e))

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
    apply(task, toolUse('1', 'Bash', { command: 'x' }))
    apply(task, toolResult('1', 'denied', { is_error: true }))
    expect(tools(task)[0].status).toBe('error')
  })

  it('accepts tool results given as content blocks, and truncates huge output', () => {
    const task = makeTask()
    apply(task, toolUse('1', 'Bash', { command: 'x' }))
    apply(task, toolResult('1', [{ type: 'text', text: 'a'.repeat(30000) }]))
    const out = tools(task)[0].output!
    expect(out.length).toBeLessThan(21000)
    expect(out).toContain('more characters')
  })

  it('only trusts the structured patch when a result is unambiguous', () => {
    const task = makeTask()
    apply(task, toolUse('1', 'Edit', {}))
    apply(task, toolUse('2', 'Edit', {}))
    apply(task, {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: '1', content: 'a' }, { type: 'tool_result', tool_use_id: '2', content: 'b' }] },
      tool_use_result: { structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-x'] }] },
    })
    expect(tools(task).every((t) => t.patch === undefined)).toBe(true)
  })

  it('records the session item once per model, not on every prompt', () => {
    const task = makeTask()
    const init = (model: string) => ({ type: 'system', subtype: 'init', model, tools: [] })
    apply(task, init('a')); apply(task, init('a')); apply(task, init('b'))
    expect(task.messages.filter((m) => m.kind === 'session')).toHaveLength(2)
  })

  it('records sub-agent tool calls with their parent', () => {
    const task = makeTask()
    apply(task, toolUse('1', 'Read', {}, 'parent-1'))
    expect(tools(task)[0].parentId).toBe('parent-1')
  })

  it('treats an error result as a failure', () => {
    const task = makeTask()
    apply(task, { type: 'result', is_error: true, result: 'boom', total_cost_usd: 0 })
    expect(task.status).toBe('error')
    expect(task.messages.at(-1)).toEqual({ kind: 'error', text: 'boom' })
  })

  it('reports a process that died without a result, but not a clean exit after one', () => {
    const died = makeTask()
    apply(died, { type: 'process_exit', code: 1, stderr: 'it broke' })
    expect(died.status).toBe('error')
    expect(died.messages.at(-1)).toEqual({ kind: 'error', text: 'it broke' })

    const fine = makeTask()
    apply(fine, { type: 'result', is_error: false, total_cost_usd: 0 })
    apply(fine, { type: 'process_exit', code: 0, stderr: '' })
    expect(fine.status).toBe('awaiting-input')
    expect(fine.messages.some((m) => m.kind === 'error')).toBe(false)
  })

  it('does not treat process_exit as proof the session exists', () => {
    const task = makeTask()
    apply(task, { type: 'process_exit', code: 1, stderr: 'x' })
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
    ;[0.1, 0.1, 0.1].forEach((c, i) => apply(task, result(0.1 * (i + 1), c)))
    expect(costs(task)).toEqual([0.1, 0.1, 0.1])
    expect(task.messages.at(-1)).toMatchObject({ tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } })
  })

  it('falls back to differencing totals when the per-prompt field is missing', () => {
    const task = makeTask()
    ;[0.03, 0.07, 0.08].forEach((t) => apply(task, result(t)))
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
    apply(task, reply(`All fixed.\n\n## Verification\nRan tests.\n\n${meta({ state: 'resolved', title: 'Fix login', description: 'Stop the redirect.' })}`))
    apply(task, result)
    expect(task.status).toBe('done')
    expect(task).toMatchObject({ title: 'Fix login', description: 'Stop the redirect.' })
    expect(task.reportedState).toBeUndefined() // consumed
    const shown = JSON.stringify(task.messages)
    expect(shown).not.toContain('task-meta')
    expect(task.messages.map((m) => m.kind)).toContain('verification')
  })
  it.each(['needs-input', 'incomplete'])('leaves the task awaiting input when the agent reports %s', (state) => {
    const task = makeTask()
    apply(task, reply(`Question?\n${meta({ state })}`))
    apply(task, result)
    expect(task.status).toBe('awaiting-input')
  })
  it('falls back to awaiting input when the agent reports nothing', () => {
    const task = makeTask()
    apply(task, reply('No block here'))
    apply(task, result)
    expect(task.status).toBe('awaiting-input')
  })
  it('does not mark a failed run done, even if it reported resolved first', () => {
    const task = makeTask()
    apply(task, reply(meta({ state: 'resolved' })))
    apply(task, { type: 'result', is_error: true, result: 'boom', total_cost_usd: 0 })
    expect(task.status).toBe('error')
  })
  it('does not carry a previous reply’s state over; a later reply can reopen the task', () => {
    const task = makeTask()
    apply(task, reply(meta({ state: 'resolved', title: 'Original' })))
    apply(task, result)
    expect(task.status).toBe('done')
    apply(task, reply(meta({ state: 'needs-input' }))) // follow-up omits title: keep the old one
    apply(task, result)
    expect(task.status).toBe('awaiting-input')
    expect(task.title).toBe('Original')
  })
  it('names the task from the first reply only; later titles and descriptions are ignored', () => {
    const task = makeTask()
    apply(task, reply(meta({ state: 'resolved', title: 'First name', description: 'First description.' })))
    apply(task, result)
    apply(task, reply(meta({ state: 'resolved', title: 'Second name', description: 'Second description.' })))
    apply(task, result)
    expect(task).toMatchObject({ title: 'First name', description: 'First description.' })
  })
  it('replaces the title taken from the first prompt with the agent’s, once', () => {
    const task = makeTask()
    task.title = 'from the prompt'
    task.titleProvisional = true
    apply(task, reply(meta({ state: 'resolved', title: 'Agent name', description: 'Agent description.' })))
    expect(task).toMatchObject({ title: 'Agent name', description: 'Agent description.', titleProvisional: undefined })
    apply(task, reply(meta({ state: 'resolved', title: 'Drifted' })))
    expect(task.title).toBe('Agent name')
  })
  it('keeps waiting for a title if the first reply had none', () => {
    const task = makeTask()
    apply(task, reply(meta({ state: 'incomplete' })))
    apply(task, result)
    expect(task.title).toBeUndefined()
    apply(task, reply(meta({ state: 'resolved', title: 'Late name', description: 'Late description.' })))
    expect(task).toMatchObject({ title: 'Late name', description: 'Late description.' })
  })
  it('keeps a reply that is only a meta block from producing an empty message', () => {
    const task = makeTask()
    apply(task, reply(meta({ state: 'resolved' })))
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
    apply(task, request)
    expect(task.messages).toEqual([{ kind: 'approval', id: 'a1', toolName: 'Bash', input: { command: 'gh issue view 1' }, key: 'Bash\n{}', state: 'pending' }])
    expect(task.status).toBe('awaiting-input')
  })
  it('cancels a question left unanswered when the process exits', () => {
    const task = makeTask({ status: 'running' })
    apply(task, request)
    apply(task, { type: 'process_exit', code: 0, stderr: '' })
    expect(task.messages[0]).toMatchObject({ kind: 'approval', state: 'cancelled' })
  })
  it('leaves an answered approval alone when the process exits', () => {
    const task = makeTask({ status: 'running' })
    apply(task, request)
    ;(task.messages[0] as any).state = 'allowed'
    apply(task, { type: 'process_exit', code: 0, stderr: '' })
    expect(task.messages[0]).toMatchObject({ state: 'allowed' })
  })
})

describe('an interrupted run', () => {
  it('is not a failure: the task waits for the next prompt and its unfinished tool calls are closed', () => {
    const t = makeTask()
    t.status = 'running'
    t.messages.push({ kind: 'tool', id: 'a', name: 'Bash', input: { command: 'sleep 99' }, status: 'running' })
    t.messages.push({ kind: 'note', label: 'Progress', text: '', pending: true })
    apply(t, { type: 'process_exit', code: null, stderr: '', interrupted: true })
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
    apply(task, reply(est({ duration: 'medium', reason: 'few files' })))
    expect(task.effortEstimate).toEqual({ duration: 'medium', reason: 'few files' })
    expect(task.messages).toEqual([]) // a reply of only the estimate adds no chat item
    apply(task, reply(`${est({ duration: 'long' })}\nWorking.`))
    expect(task.effortEstimate?.duration).toBe('long')
    expect(JSON.stringify(task.messages)).not.toContain('effort-estimate')
    expect(task.messages).toMatchObject([{ kind: 'assistant', text: 'Working.' }])
  })
})

describe('friendlyAgentError', () => {
  it('tells a run that needs a sign-in, whichever agent it is, from other failures', async () => {
    const { needsSignIn } = await import('../../src/model/events')
    for (const error of ['API Error: 401 · OAuth token has expired · Please run /login', 'GitHub Copilot is not signed in.', 'Not logged in', 'Invalid API key']) expect(needsSignIn(error), error).toBe(true)
    for (const error of ['Simulated failure', 'Agent exited unexpectedly (code 1)', 'listening on port 4010']) expect(needsSignIn(error), error).toBe(false)
  })
  it('explains a missing claude binary and a signed-out CLI, and leaves other errors alone', async () => {
    const { friendlyAgentError } = await import('../../src/model/events')
    expect(friendlyAgentError('spawn claude ENOENT')).toMatch(/Install Claude Code[\s\S]*spawn claude ENOENT/)
    expect(friendlyAgentError('Invalid API key · Please run /login')).toMatch(/not signed in/)
    expect(friendlyAgentError('Something else broke')).toBe('Something else broke')
  })
})

describe('other coding agents', () => {
  it('does not take a Copilot task’s model or effort as Claude’s default', async () => {
    const { claudeDefaultModel, claudeDefaultEffort } = await import('../../src/model/settings')
    claudeDefaultModel.value = ''; claudeDefaultEffort.value = ''
    const session = { type: 'session' as const, model: 'gpt-5', cwd: '/c', toolCount: 0, defaultEffort: 'high' }
    applyAgentEvent(makeTask({ harness: 'copilot', runModel: '', runEffort: '' }), session)
    expect([claudeDefaultModel.value, claudeDefaultEffort.value]).toEqual(['', ''])
    applyAgentEvent(makeTask({ runModel: '', runEffort: '' }), session)
    expect([claudeDefaultModel.value, claudeDefaultEffort.value]).toEqual(['gpt-5', 'high'])
    claudeDefaultModel.value = ''; claudeDefaultEffort.value = ''
  })
  it('shows a Copilot failure as it is, without the advice about signing in to Claude Code', () => {
    const msg = 'GitHub Copilot is not signed in. authentication failed (401)'
    const copilot = makeTask({ harness: 'copilot' })
    applyAgentEvent(copilot, { type: 'result', ok: false, durationMs: 0, turns: 0, denials: [], error: msg })
    expect(copilot.messages.at(-1)).toMatchObject({ kind: 'error', text: msg })
    const claude = makeTask()
    applyAgentEvent(claude, { type: 'result', ok: false, durationMs: 0, turns: 0, denials: [], error: msg })
    expect((claude.messages.at(-1) as { text: string }).text).toMatch(/^Claude Code is not signed in/)
  })
  it('applies a Copilot run’s events like any other, and with only a total cost differences it', () => {
    const task = makeTask({ harness: 'copilot' })
    ;[
      { type: 'text' as const, text: 'Done.\n<task-meta>{"state":"resolved","title":"T"}</task-meta>' },
      { type: 'tool_start' as const, id: 'c', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool_end' as const, id: 'c', ok: true, output: 'a' },
      { type: 'result' as const, ok: true, durationMs: 1, turns: 1, denials: [] },
    ].forEach((e) => applyAgentEvent(task, e))
    expect(task.status).toBe('done')
    expect(task.title).toBe('T')
    expect(tools(task)[0]).toMatchObject({ name: 'Bash', status: 'ok', output: 'a' })
    expect(task.messages.at(-1)).toMatchObject({ kind: 'summary', costUsd: 0, totalCostUsd: 0 })
  })
})

describe('background work', () => {
  const result = { type: 'result', is_error: false, duration_ms: 1, num_turns: 1, total_cost_usd: 0, permission_denials: [] }
  const say = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } })

  it('waits on a background command, resumes when the agent speaks again, then settles', () => {
    const task = makeTask()
    ;[toolUse('1', 'Bash', { command: 'npm test', run_in_background: true }), toolResult('1', 'started'), say('Running in the background.'), result].forEach((e) => apply(task, e))
    expect(task.status).toBe('background')
    apply(task, say('The specs passed.'))
    expect(task.status).toBe('running')
    apply(task, result)
    expect(task.status).toBe('awaiting-input')
  })

  it('ignores foreground commands', () => {
    const task = makeTask()
    ;[toolUse('1', 'Bash', { command: 'ls' }), toolResult('1', 'x'), result].forEach((e) => apply(task, e))
    expect(task.status).toBe('awaiting-input')
  })

  it('settles when the process exits while waiting, honouring a resolved state', () => {
    const task = makeTask()
    ;[toolUse('1', 'Bash', { command: 'x', run_in_background: true }), say('<task-meta>{"state":"resolved"}</task-meta>'), result, { type: 'process_exit', code: 0, stderr: '' }].forEach((e) => apply(task, e))
    expect(task.status).toBe('done')
    expect(task.backgroundCalls).toBeUndefined()
  })

  // The shape and order of these events are as recorded from the real CLI.
  const list = (...ids: string[]) => ({ type: 'system', subtype: 'background_tasks_changed', tasks: ids.map((task_id) => ({ task_id, task_type: 'local_bash' })) })
  const background = (id: string) => toolUse(id, 'Bash', { command: 'x', run_in_background: true })

  it('keeps waiting for the other jobs when one finishes and wakes the agent', () => {
    const task = makeTask()
    ;[background('1'), list('a'), background('2'), list('a', 'b'), say('Waiting.'), result].forEach((e) => apply(task, e))
    expect(task.status).toBe('background')
    ;[list('b'), say('One done.'), result].forEach((e) => apply(task, e))
    expect(task.status).toBe('background')
    ;[list(), say('Both done.'), result].forEach((e) => apply(task, e))
    expect(task.status).toBe('awaiting-input')
  })

  it('waits on a command moved to the background for overrunning its time limit', () => {
    const task = makeTask()
    ;[toolUse('1', 'Bash', { command: 'make', timeout: 2000 }), list('a'), toolResult('1', 'moved to the background'), say('Waiting.'), result].forEach((e) => apply(task, e))
    expect(task.status).toBe('background')
  })

  it('does not wait on a job that finished before the turn did', () => {
    const task = makeTask()
    ;[background('1'), list('a'), list(), say('Already done.'), result].forEach((e) => apply(task, e))
    expect(task.status).toBe('awaiting-input')
  })

  it('still has a wakeup to wait for after something else woke the agent, until it is stopped', () => {
    const task = makeTask()
    ;[toolUse('1', 'Monitor', {}), list('a'), toolUse('2', 'ScheduleWakeup', { delaySeconds: 60 }), say('Waiting.'), result, list(), say('The monitor fired.'), result].forEach((e) => apply(task, e))
    expect(task.status).toBe('background')
    ;[toolUse('3', 'ScheduleWakeup', { stop: true }), say('Stopped the loop.'), result].forEach((e) => apply(task, e))
    expect(task.status).toBe('awaiting-input')
  })

  it('forgets it all when the process exits', () => {
    const task = makeTask()
    ;[list('a'), toolUse('1', 'ScheduleWakeup', { delaySeconds: 60 }), result, { type: 'process_exit', code: 0, stderr: '' }].forEach((e) => apply(task, e))
    expect(task).toMatchObject({ status: 'awaiting-input', background: undefined, wakeup: undefined })
  })
})

describe('prompt suggestions', () => {
  const finished = (status: Task['status']) => ({ status, messages: [] }) as unknown as Task

  it('records the latest suggestion once the reply is over, without touching status or transcript', () => {
    for (const status of ['done', 'awaiting-input'] as const) {
      const task = finished(status)
      applyAgentEvent(task, { type: 'suggestion', text: 'run the tests' })
      applyAgentEvent(task, { type: 'suggestion', text: 'commit this' })
      expect(task).toMatchObject({ suggestion: 'commit this', status, messages: [] })
    }
  })

  it('ignores one that arrives while the agent is working', () => {
    const task = finished('running')
    applyAgentEvent(task, { type: 'suggestion', text: 'stale' })
    expect(task.suggestion).toBeUndefined()
  })

  it('drops it when background work wakes the agent again', () => {
    const task = finished('background')
    applyAgentEvent(task, { type: 'suggestion', text: 'too early' })
    applyAgentEvent(task, { type: 'text', text: 'The background job finished.' })
    expect(task.suggestion).toBeUndefined()
  })
})

describe('extractReviewComments', () => {
  const block = (o: unknown) => `<review-comments>${JSON.stringify(o)}</review-comments>`
  it('takes the summary and well-formed comments out of the reply, defaulting to the new side of the file', () => {
    const r = extractReviewComments(`Findings.\n\n${block({ summary: ' Fine. ', comments: [{ path: 'a.ts', line: 3, body: ' Why? ' }, { path: 'b.ts', line: 9, side: 'LEFT', body: 'Keep.' }] })}`)
    expect(r.text).toBe('Findings.')
    expect(r.review).toEqual({ summary: 'Fine.', comments: [{ path: 'a.ts', line: 3, side: 'RIGHT', body: 'Why?' }, { path: 'b.ts', line: 9, side: 'LEFT', body: 'Keep.' }] })
  })
  it('drops comments without a file, a whole line number or some text, and an odd side becomes RIGHT', () => {
    const r = extractReviewComments(block({ comments: [{ line: 1, body: 'x' }, { path: 'a', line: 0, body: 'x' }, { path: 'a', line: 1.5, body: 'x' }, { path: 'a', line: 1, body: '  ' }, { path: 'a', line: 2, side: 'UP', body: 'ok' }, null] }))
    expect(r.review?.comments).toEqual([{ path: 'a', line: 2, side: 'RIGHT', body: 'ok' }])
  })
  it('ignores malformed or empty blocks (still hiding them), and the last valid block wins', () => {
    expect(extractReviewComments('a <review-comments>{oops</review-comments> b')).toEqual({ text: 'a  b', review: undefined })
    expect(extractReviewComments(block({ comments: [] })).review).toBeUndefined()
    const r = extractReviewComments(`${block({ summary: 'one' })} ${block({ summary: 'two' })}`)
    expect(r.review?.summary).toBe('two')
  })
  it('is not fooled by a mention of the tag in the prose', () => {
    const r = extractReviewComments(`I will end with a <review-comments> block.\n${block({ summary: 'real' })}`)
    expect(r.review?.summary).toBe('real')
    expect(r.text).toContain('I will end with a <review-comments> block.')
  })
  it('caps the number of comments', () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ path: 'a', line: i + 1, body: 'x' }))
    expect(extractReviewComments(block({ comments: many })).review?.comments).toHaveLength(100)
  })
})

describe('review comments in a reply', () => {
  const reply = (task: Task) => apply(task, { type: 'assistant', message: { content: [{ type: 'text', text: 'Findings.\n<review-comments>{"summary":"S","comments":[{"path":"a.ts","line":2,"body":"B"}]}</review-comments>' }] } })
  it('become the task\'s draft review and are hidden from the transcript, for a pull request review', () => {
    const task = makeTask({ type: 'review-pr' })
    reply(task)
    expect(task.reviewDraft).toEqual({ summary: 'S', comments: [{ path: 'a.ts', line: 2, side: 'RIGHT', body: 'B' }] })
    expect(task.messages.filter((m) => m.kind === 'assistant').map((m: any) => m.text)).toEqual(['Findings.'])
  })
  it('are left alone in any other kind of task', () => {
    const task = makeTask({ type: 'prompt' })
    reply(task)
    expect(task.reviewDraft).toBeUndefined()
    expect(task.messages.some((m: any) => /review-comments/.test(m.text ?? ''))).toBe(true)
  })
  it('a later review replaces the earlier draft, even one already filed', () => {
    const task = makeTask({ type: 'review-pr' })
    reply(task)
    task.reviewDraft!.state = 'filed'
    reply(task)
    expect(task.reviewDraft!.state).toBeUndefined()
  })
})
