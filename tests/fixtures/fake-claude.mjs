#!/usr/bin/env node
/**
 * A stand-in for the `claude` CLI, selected with CLAUDE_BIN, for tests. It reads the prompt from stdin
 * and prints a canned `--output-format stream-json` conversation, so tests are fast, free and deterministic.
 *
 * Magic words in the prompt:
 *   "dirty" - also writes an uncommitted file into the working directory
 *   "slow"  - takes ~1.5s before finishing
 *   "fail"  - finishes with an error result
 *   "question"   - reports state needs-input (it is waiting for an answer)
 *   "unfinished" - reports state incomplete
 * Like the real instruction, title/description are given on the first reply of a session only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const resumed = args.includes('--resume')
const sessionId = flag('--resume') ?? flag('--session-id') ?? 'no-session'

let prompt = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => (prompt += d))
process.stdin.on('end', async () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
  const cwd = process.cwd()
  const turnCost = 0.01
  // Claude reports a cumulative session total as well as the per-prompt figure; mimic that.
  const totalFile = path.join(os.tmpdir(), `fake-claude-total-${sessionId}`)
  const total = (resumed && fs.existsSync(totalFile) ? Number(fs.readFileSync(totalFile, 'utf8')) : 0) + turnCost
  fs.writeFileSync(totalFile, String(total))

  out({ type: 'system', subtype: 'init', session_id: sessionId, model: 'fake-model', tools: ['Bash', 'Read', 'Edit'], cwd })
  if (/dirty/i.test(prompt)) fs.writeFileSync(path.join(cwd, 'dirty.txt'), 'uncommitted\n')

  const toolUse = (id, name, input) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null })
  const toolResult = (id, content) => out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] }, parent_tool_use_id: null })
  toolUse('tool_1', 'Bash', { command: 'ls' })
  toolResult('tool_1', fs.readdirSync(cwd).filter((f) => f !== '.git').join('\n'))
  toolUse('tool_2', 'Read', { file_path: path.join(cwd, 'README.md') })
  toolResult('tool_2', '1\thello')

  if (/slow/i.test(prompt)) await new Promise((r) => setTimeout(r, 1500))

  const state = /question/i.test(prompt) ? 'needs-input' : /unfinished/i.test(prompt) ? 'incomplete' : 'resolved'
  const meta = { state, ...(resumed ? {} : { title: prompt.trim().split(/\s+/).slice(0, 3).join(' '), description: `Fake description of: ${prompt.trim()}` }) }
  out({
    type: 'assistant',
    message: { content: [{ type: 'text', text: `You said: **${prompt.trim()}**\n\nSession was ${resumed ? 'resumed' : 'new'}.\n\n## Verification\nRan \`ls\` and read README.md; both worked.\n\n<task-meta>${JSON.stringify(meta)}</task-meta>` }] },
    parent_tool_use_id: null,
  })
  const failing = /fail/i.test(prompt)
  out({
    type: 'result', subtype: failing ? 'error_during_execution' : 'success', is_error: failing, result: failing ? 'Simulated failure' : 'done',
    duration_ms: 1234, num_turns: 3, total_cost_usd: total, permission_denials: [],
    usage: { input_tokens: 10, output_tokens: 20 },
    model_usage_since_last_result: { 'fake-model': { costUSD: turnCost, inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 100, cacheCreationInputTokens: 5 } },
  })
})
