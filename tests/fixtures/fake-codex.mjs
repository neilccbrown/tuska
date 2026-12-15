#!/usr/bin/env node
/**
 * A stand-in for the `codex` CLI, selected with CODEX_BIN, for tests. It answers `--version` and `login status`, and for
 * `exec` reads the prompt from stdin and prints a canned `--json` conversation (a thread, a command, a reply, a result).
 *
 * Magic words in the prompt:
 *   "which args" - the reply lists how it was started: new or resumed thread, working directory, and the -c settings
 *   "which env"  - the reply lists which canary environment variables it can see
 *   "show-diff" - connects to the app's MCP server as configured by `-c mcp_servers.tuska=...` (token from the environment variable
 *                 it names), lists its tools, calls show_diff and reports both
 *   "edit"       - also reports a file change
 *   "slow"       - takes ~1.5s before finishing
 *   "fail"       - the turn fails with an error
 *   "signed-out" - exits non-zero without a result, saying it is not logged in
 *   "retry"      - sends a retry notice (an `error` event) before succeeding
 *   "run-command" - starts a command that never ends (its id goes in CODEX_FAKE_COMMAND_PID_FILE) and waits
 * CODEX_FAKE_LOGGED_OUT=1 makes `login status` exit non-zero.
 */
import fs from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startCommand } from './run-command.mjs'

const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('codex-cli 0.0.0-fake'); process.exit(0) }
if (args[0] === 'login' && args[1] === 'status') {
  if (process.env.CODEX_FAKE_LOGGED_OUT) { console.error('Not logged in'); process.exit(1) }
  console.error('Logged in using ChatGPT'); process.exit(0)
}

// The app server: only the model list, which is all the app asks of the fake.
if (args[0] === 'app-server') {
  const efforts = (...all) => all.map((reasoningEffort) => ({ reasoningEffort }))
  const models = [
    { model: 'fake-big', isDefault: true, supportedReasoningEfforts: efforts('low', 'high', 'ultra') },
    { model: 'fake-small', supportedReasoningEfforts: efforts('minimal', 'low') },
    { model: 'fake-hidden', hidden: true, supportedReasoningEfforts: [] },
  ]
  let pending = ''
  process.stdin.setEncoding('utf8').on('data', (chunk) => {
    pending += chunk
    let nl
    while ((nl = pending.indexOf('\n')) >= 0) {
      const { id, method } = JSON.parse(pending.slice(0, nl))
      pending = pending.slice(nl + 1)
      if (id !== undefined) console.log(JSON.stringify({ id, result: method === 'model/list' ? { data: models, nextCursor: null } : {} }))
    }
  })
  await new Promise((resolve) => process.stdin.on('end', resolve))
  process.exit(0)
}

const resumed = args[1] === 'resume'
const prompt = fs.readFileSync(0, 'utf8')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const settings = args.flatMap((a, i) => (args[i - 1] === '-c' ? [a] : []))
const setting = (key) => settings.find((s) => s.startsWith(`${key}=`))?.slice(key.length + 1)
const threadId = resumed ? args.find((a) => /^[0-9a-f-]{36}$/.test(a)) : '01a24533-14a7-78a3-8c62-66b5ffd465b1'

if (/signed-out/.test(prompt)) { out({ type: 'error', message: 'Not logged in' }); console.error('Not logged in'); process.exit(1) }

out({ type: 'thread.started', thread_id: threadId })
out({ type: 'turn.started' })
if (/retry/.test(prompt)) out({ type: 'error', message: 'Reconnecting... 1/5' })
out({ type: 'item.started', item: { id: 'item_0', type: 'command_execution', command: "/bin/zsh -lc 'cat a.txt'", aggregated_output: '', exit_code: null, status: 'in_progress' } })
if (/run-command/.test(prompt)) {
  startCommand(process.env.CODEX_FAKE_COMMAND_PID_FILE)
  await new Promise((r) => setTimeout(r, 60_000))
}
if (/slow/.test(prompt)) await new Promise((r) => setTimeout(r, 1500))
out({ type: 'item.completed', item: { id: 'item_0', type: 'command_execution', command: "/bin/zsh -lc 'cat a.txt'", aggregated_output: 'hello\n', exit_code: 0, status: 'completed' } })
if (/edit/.test(prompt)) out({ type: 'item.completed', item: { id: 'item_1', type: 'file_change', changes: [{ path: 'a.txt', kind: 'update' }], status: 'completed' } })

// AI search (an `exec --ephemeral` with a <search_query> prompt): name digest messages containing the query's first word.
if (/<search_query>/.test(prompt)) {
  if (/search-fail/.test(prompt)) { out({ type: 'turn.failed', error: { message: 'The model is unavailable' } }); process.exit(1) }
  const q = (/<search_query>\n([^\n]*)/.exec(prompt)?.[1] ?? '').split(' ')[0].toLowerCase()
  const lines = (prompt.split('<candidates>\n')[1] ?? '').split('\n').filter((l) => /^\d+[ep]?\d*\.\d+ /.test(l) && l.toLowerCase().includes(q))
  out({ type: 'item.completed', item: { id: 'item_s', type: 'agent_message', text: lines.length ? lines.map((l) => `${l.split(' ')[0]} | codex match for ${q}`).join('\n') : 'NONE' } })
  out({ type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } })
  process.exit(0)
}

let reply = `Session was ${resumed ? 'resumed' : 'new'}. The request was: ${prompt.trim().split('\n')[0]}`
if (/which args/.test(prompt)) {
  reply += `\nCommand: ${args.slice(0, 3).join(' ')}\nCwd: ${process.cwd()}\nC flag: ${args.includes('-C') ? args[args.indexOf('-C') + 1] : 'none'}`
  for (const k of ['sandbox_mode', 'approval_policy', 'sandbox_workspace_write.writable_roots', 'sandbox_workspace_write.network_access', 'model', 'model_reasoning_effort'])
    reply += `\n${k}: ${setting(k) ?? 'unset'}`
  reply += `\nInstructions mention task-meta: ${/task-meta/.test(setting('developer_instructions') ?? '')}`
  reply += `\nInstructions mention port: ${/own dev-server port/.test(setting('developer_instructions') ?? '')}`
}
if (/which env/.test(prompt)) {
  for (const k of ['OPENAI_API_KEY', 'CODEX_HOME', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'NPM_TOKEN', 'PORT'])
    reply += `\n${k}: ${process.env[k] === undefined ? 'unset' : 'set'}`
}
if (/show-diff/.test(prompt)) {
  const cfg = setting('mcp_servers.tuska') ?? ''
  const url = /url="([^"]+)"/.exec(cfg)?.[1]
  const tokenVar = /bearer_token_env_var="([^"]+)"/.exec(cfg)?.[1]
  const token = tokenVar ? process.env[tokenVar] : undefined
  if (!url || !token) reply += '\nShow diff: not configured'
  else {
    const client = new Client({ name: 'fake-codex', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
    const tools = (await client.listTools()).tools.map((t) => t.name)
    const result = await client.callTool({ name: 'show_diff', arguments: {} })
    await client.close()
    reply += `\nShow diff: tools=${tools.join(',')} result=${result.content[0].text} tokenOnCommandLine=${args.some((a) => a.includes(token))}`
  }
}
out({ type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: reply } })

if (/fail/.test(prompt)) { out({ type: 'turn.failed', error: { message: 'The model is unavailable' } }); process.exit(1) }
out({ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 600, cache_write_input_tokens: 0, output_tokens: 20, reasoning_output_tokens: 0 } })
