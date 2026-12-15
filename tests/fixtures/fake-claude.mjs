#!/usr/bin/env node
/**
 * A stand-in for the `claude` CLI, selected with CLAUDE_BIN, for tests. It reads the prompt from stdin
 * and prints a canned `--output-format stream-json` conversation, so tests are fast, free and deterministic.
 *
 * Magic words in the prompt:
 *   "dirty" - also writes an uncommitted (git-added) one-line file into the working directory
 *   "slow"  - takes ~1.5s before finishing
 *   "glacial" - takes ~4s before finishing (long enough to watch the elapsed time tick)
 *   "endless" - takes ~20s before finishing (long enough for the "Progress?" button, which appears after 15s)
 *   "fail"  - finishes with an error result
 *   "[review-comments]" - ends its reply with a <review-comments> block (two good comments and one without a file) for a pull request review
 *   "[suggest:text]" - after the result, predicts "text" as the next prompt (only if run with --prompt-suggestions)
 *   "[linger]" - stays alive ~5s after the result before predicting or exiting
 *   "approval"   - first asks the host for permission to run `make deploy` (via --permission-prompt-tool), then
 *                  runs it or reports it was refused, like the real CLI does
 *   "show-diff"  - calls the app's `show_diff` MCP tool (as the real CLI does when asked to show what changed) and reports its answer,
 *                  and whether it was allowed in advance (--allowedTools) and told it is inside the app (TUSKA=1)
 *   "ask-user-question" - asks the user two multiple-choice questions (AskUserQuestion) via --permission-prompt-tool, and reports
 *                  the answers (or that the user skipped) in its reply
 *   "push"       - commits a file and pushes it to a new branch on origin (like an agent pushing for CI)
 *   "commit"     - commits a file locally but does not push
 *   "[cost:0.5]"  - sets what the run costs (default 0.01), which also moves the account-wide 5-hour meter
 *   "which port" - also reports the dev-server environment it was started with (PORT, whether the port guard is
 *                  loaded, whether its system prompt mentions the port)
 *   "which env" - also reports which of a few canary environment variables it can see (secrets the app must not pass on,
 *                  a variable the user passed through, the approval token, and whether the inherited CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, which breaks auto mode, was removed)
 *   "which choice" - also reports the model and effort it was asked for
 *   "which settings" - also reports which settings sources it was told to read (the app limits it to the user's own)
 *   "which sandbox" - also reports whether it was started with sandbox settings (--settings) and what they enable
 *   "which instructions" - also reports the user's extra instructions found in its system prompt
 *   FAKE_CLAUDE_SIGNED_OUT=<file> - while that file exists, is signed out (`auth login` removes it)
 *   "run-command" - starts a command that never ends (its id goes in FAKE_CLAUDE_COMMAND_PID_FILE) and waits
 *   "expire-midway" - fails part-way through as the real CLI does when its sign-in expires (and signs out, if FAKE_CLAUDE_SIGNED_OUT is set)
 *   FAKE_CLAUDE_PID_FILE set - writes its process id there as a run starts (to check the app really stops it)
 *   "--tools" given (the Engage pane's read-only session) - also reports the tools, permission mode and whether an approval tool was wired up
 *   "question"   - reports state needs-input (it is waiting for an answer)
 *   "--output-format text" with an <activity_log> (the "Progress?" button) - answers with what the log says was requested
 *                  and whether a tool was running; "progress-fail" in the log makes it fail
 *   "--output-format text" with <search_query> (AI search) - names the digest messages containing the query's first word ("<task>.<message> | why"), else NONE; "search-fail" in the prompt makes it fail
 *   "--output-format text" with <commit_diff> (the History view's "AI summary") - names the commit's subject and how many files the diff touches; "commit-summary-fail" in the prompt makes it fail
 *   "--output-format text" (the command summarizer) - prints "Checking what <first word of the command> reports"
 *   "unfinished" - reports state incomplete
 *   "crash-midway" - is killed outright (SIGKILL, as the out-of-memory killer does) after its tool calls, with no result
 *   "exit-quietly" - exits successfully after its tool calls without ever sending a result
 *   "garbage-output" - mixes non-JSON, truncated JSON, unknown events, an orphan tool result and a 3 MB line into its stream, then carries on as normal
 *   "hang-silent" - prints nothing at all and never ends (until it is stopped)
 *   "stubborn" - ignores SIGTERM and never ends, so it takes a kill to stop it (its id goes in FAKE_CLAUDE_PID_FILE)
 *   "flood" - writes ~6 MB to stderr and ~6 MB of non-JSON to stdout while it works, then finishes as normal
 *   "stderr-then-crash" - writes a message to stderr and exits 3 without a result
 *   FAKE_CLAUDE_UNEXECUTABLE is handled by the tests themselves (a launcher that cannot be run)
 * Like the real instruction, title/description are given only when the system prompt asks for them (the task has no title yet).
 */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startCommand } from './run-command.mjs'

const args = process.argv.slice(2)
// The app's startup check (electron/backends/claude.ts): installed, and signed in. Answer at once rather than waiting for a prompt.
if (args[0] === '--version') { console.log('0.0.0 (fake)'); process.exit(0) }
// Signed out for as long as the file FAKE_CLAUDE_SIGNED_OUT names exists; `auth login` removes it.
const signedOutFile = process.env.FAKE_CLAUDE_SIGNED_OUT
const signedOut = !!signedOutFile && fs.existsSync(signedOutFile)
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({ loggedIn: !signedOut })); process.exit(signedOut ? 1 : 0) }
if (args[0] === 'auth' && args[1] === 'login') { if (signedOutFile) fs.rmSync(signedOutFile, { force: true }); process.exit(0) }
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const resumed = args.includes('--resume')
const sessionId = flag('--resume') ?? flag('--session-id') ?? 'no-session'

// Like the real CLI, read --mcp-config (a JSON file, or a JSON string) once at startup: the app deletes the file as soon as
// the CLI first connects, so it must not be read again later.
const mcpConfig = (() => {
  const v = flag('--mcp-config')
  if (!v) return undefined
  return JSON.parse(v.trim().startsWith('{') ? v : fs.readFileSync(v, 'utf8'))
})()

/** Calls an MCP tool of the app's server, named like Claude Code names it (mcp__<server>__<tool>), and returns its text. */
async function callHostTool(tool, args) {
  const [, serverName, name] = tool.split('__')
  const server = mcpConfig.mcpServers[serverName]
  const headers = Object.fromEntries(Object.entries(server.headers ?? {}).map(([k, v]) => [k, String(v).replace(/\$\{(\w+)\}/g, (_, n) => process.env[n] ?? '')]))
  const client = new Client({ name: 'fake-claude', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } }))
  const result = await client.callTool({ name, arguments: args })
  await client.close()
  return result.content[0].text
}

/** Calls the MCP permission tool named by --permission-prompt-tool, as the real CLI does. */
async function askHost(toolName, input) {
  const tool = flag('--permission-prompt-tool') // mcp__<server>__approve
  if (!mcpConfig || !tool) return { behavior: 'deny', message: 'This command requires approval' } // headless with nobody to ask
  return JSON.parse(await callHostTool(tool, { tool_name: toolName, input }))
}

const accountFile = process.env.FAKE_CLAUDE_STATE ?? path.join(os.tmpdir(), 'fake-claude-account.json')
const capacityUsd = Number(process.env.FAKE_CLAUDE_CAPACITY_USD ?? 100) // dollars that would fill the 5-hour window
function readAccount() {
  let a
  try { a = JSON.parse(fs.readFileSync(accountFile, 'utf8')) } catch { /* first run */ }
  const nowS = Math.floor(Date.now() / 1000)
  // The window keeps one reset time until it passes, like the real one (calibration relies on that).
  if (!a || a.resetsAt <= nowS) a = { resetsAt: nowS + Number(process.env.FAKE_CLAUDE_RESETS_IN_MIN ?? 150) * 60, spentUsd: 0 }
  return a
}
const utilization = (a, extraCost) => Math.min(1, Math.round((0.4 + (a.spentUsd + extraCost) / capacityUsd) * 100) / 100)

let prompt = ''
/** Messages that arrived on stdin after the prompt, while working (`--input-format stream-json`). */
const steered = []
const streaming = flag('--input-format') === 'stream-json'
let started = false
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  prompt += d
  if (!streaming) return
  // Like the real CLI, start on the first line without waiting for stdin to close, and take in later ones as they come.
  const lines = prompt.split('\n')
  prompt = lines.pop()
  for (const line of lines) {
    if (!started) { started = true; void main(line) }
    else steered.push(JSON.parse(line).message.content.filter((c) => c.type === 'text').map((c) => c.text).join(''))
  }
})
process.stdin.on('end', () => { if (!streaming) void main(prompt) })

async function main(input) {
  let prompt = input
  // `--input-format stream-json`: one JSON line holding the message (images and text).
  let imageReport = ''
  if (streaming) {
    const content = JSON.parse(prompt).message.content
    const images = content.filter((c) => c.type === 'image')
    prompt = content.filter((c) => c.type === 'text').map((c) => c.text).join('')
    if (images.length) imageReport = `\n\nSaw ${images.length} inline image(s): ${images.map((i) => `${i.source.media_type} ${Buffer.from(i.source.data, 'base64').length} bytes`).join(', ')}.`
  }
  // The command summarizer runs as `claude -p --output-format text`: answer with a canned one-liner (or fail), no session.
  if (flag('--output-format') === 'text') {
    if (prompt.includes('<search_query>')) {
      // AI search: `search-fail` fails; otherwise name the task(s) whose digest line contains the query's first word, else NONE.
      if (/search-fail/.test(prompt)) { process.stderr.write('boom'); process.exit(1) }
      const q = (/<search_query>\n([^\n]*)/.exec(prompt)?.[1] ?? '').split(' ')[0].toLowerCase()
      const lines = (prompt.split('<candidates>\n')[1] ?? '').split('\n').filter((l) => /^\d+[ep]?\d*\.\d+ /.test(l) && l.toLowerCase().includes(q))
      process.stdout.write(lines.length ? lines.map((l) => `${l.split(' ')[0]} | fake match for ${q}`).join('\n') + '\n' : 'NONE\n')
      return
    }
    if (prompt.includes('<commit_diff>')) {
      if (/commit-summary-fail/.test(prompt)) { process.stderr.write('boom'); process.exit(1) }
      const subject = /<commit_message>\n([^\n]*)/.exec(prompt)?.[1] ?? ''
      process.stdout.write(`Fake summary of **${subject}**, touching ${prompt.match(/^diff --git /gm)?.length ?? 0} file(s).\n`)
      return
    }
    if (prompt.includes('<activity_log>')) {
      if (/progress-fail/.test(prompt)) { process.stderr.write('boom'); process.exit(1) }
      const request = /REQUEST: ([^\n]*)/.exec(prompt)?.[1] ?? 'unknown'
      process.stdout.write(`The agent is ${/No tool call is running/.test(prompt) ? 'thinking' : 'running a tool'}. The request was: ${request}\n`)
      return
    }
    fs.appendFileSync(process.env.FAKE_CLAUDE_SUMMARY_LOG ?? path.join(os.tmpdir(), 'fake-claude-summaries.log'), prompt.length + '\n')
    if (/summarizer-fail/.test(prompt)) { process.stderr.write('boom'); process.exit(1) }
    const cmd = /<command>\n([^\n]*)/.exec(prompt)?.[1] ?? ''
    process.stdout.write(`Checking what ${cmd.split(' ')[0]} reports\n`)
    return
  }
  if (process.env.FAKE_CLAUDE_PID_FILE) fs.writeFileSync(process.env.FAKE_CLAUDE_PID_FILE, String(process.pid))
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
  if (signedOut) {
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', duration_ms: 1, num_turns: 0, total_cost_usd: 0, permission_denials: [] })
    process.exitCode = 1
    return
  }
  if (/hang-silent/.test(prompt)) { await new Promise(() => setInterval(() => {}, 1000)) }
  if (/stubborn/.test(prompt)) { process.on('SIGTERM', () => {}); await new Promise(() => setInterval(() => {}, 1000)) }
  const cwd = process.cwd()
  const costTag = /\[cost:([\d.]+)\]/.exec(prompt)
  const turnCost = costTag ? Number(costTag[1]) : 0.01

  // The account-wide 5-hour meter, shared by every run (and so every task), like the real one. It starts at 40%,
  // rises by (cost / capacity) and is reported in whole percent, as the real CLI does.
  const account = readAccount()
  const rateEvent = (extraCost) => out({
    type: 'rate_limit_event',
    rate_limit_info: {
      status: 'allowed', rateLimitType: 'five_hour',
      unifiedWindows: {
        five_hour: { utilization: utilization(account, extraCost), resetsAt: account.resetsAt, status: 'allowed' },
        seven_day: { utilization: 0.32, resetsAt: account.resetsAt + 3 * 86400, status: 'allowed' },
      },
    },
  })
  // Claude reports a cumulative session total as well as the per-prompt figure; mimic that.
  const totalFile = path.join(os.tmpdir(), `fake-claude-total-${sessionId}`)
  const total = (resumed && fs.existsSync(totalFile) ? Number(fs.readFileSync(totalFile, 'utf8')) : 0) + turnCost
  fs.writeFileSync(totalFile, String(total))

  out({ type: 'system', subtype: 'init', session_id: sessionId, model: 'fake-model', tools: ['Bash', 'Read', 'Edit'], cwd, permissionMode: flag('--permission-mode'),
    slash_commands: ['model', 'compact', 'clear', 'doctor', 'remote-control', 'code-review', 'my-skill', '__internal'],
    terminal_slash_commands: ['doctor'] })
  if (/dirty/i.test(prompt)) fs.writeFileSync(path.join(cwd, 'dirty.txt'), 'uncommitted\n')
  if (/dirty/i.test(prompt)) execSync('git add dirty.txt', { cwd }) // like the real agent is told to

  const toolUse = (id, name, input) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null })
  const toolResult = (id, content, extra = {}) => out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }] }, parent_tool_use_id: null })
  toolUse('tool_1', 'Bash', { command: 'ls' })
  toolResult('tool_1', fs.readdirSync(cwd).filter((f) => f !== '.git').join('\n'))
  toolUse('tool_2', 'Read', { file_path: path.join(cwd, 'README.md') })
  toolResult('tool_2', '1\thello')
  rateEvent(turnCost / 2) // a reading part-way through the run, as the real CLI emits one per request

  if (/crash-midway/.test(prompt)) process.kill(process.pid, 'SIGKILL')
  // Exit outright: the app keeps stdin open until a result, which would otherwise keep this process alive.
  if (/exit-quietly/.test(prompt)) process.exit(0)
  if (/stderr-then-crash/.test(prompt)) { process.stderr.write('fatal: the fake agent hit a snag\n', () => process.exit(3)); return }
  if (/garbage-output/.test(prompt)) {
    process.stdout.write('this is not json at all\n')
    process.stdout.write('{"type":"assistant","message":{"content":[{"type":"te\n') // cut off
    process.stdout.write('{"type":"from-the-future","payload":{"deep":[1,2,3]}}\n')
    process.stdout.write('null\n[]\n42\n"just a string"\n{"type":null}\n{}\n')
    process.stdout.write('\u0000\u0001\ufffd binary \xff\xfe junk\n')
    toolResult('no_such_tool_use', 'a result nobody asked for')
    process.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(3 * 1024 * 1024) }] }, parent_tool_use_id: null }) + '\n')
  }
  if (/flood/.test(prompt)) {
    const chunk = 'noise '.repeat(1000) + '\n'
    for (let i = 0; i < 1000; i++) { process.stderr.write(chunk); process.stdout.write(chunk) }
  }

  if (/expire-midway/.test(prompt)) {
    if (signedOutFile) fs.writeFileSync(signedOutFile, '')
    out({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 401 · OAuth token has expired · Please run /login', duration_ms: 1, num_turns: 1, total_cost_usd: total, permission_denials: [] })
    process.exitCode = 1
    return
  }

  if (/\b(push|commit)\b/i.test(prompt)) {
    const sh = (cmd) => execSync(cmd, { cwd, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 'f', GIT_AUTHOR_EMAIL: 'f@f', GIT_COMMITTER_NAME: 'f', GIT_COMMITTER_EMAIL: 'f@f' } })
    const stamp = `${Date.now()}-${process.pid}`
    fs.writeFileSync(path.join(cwd, `change-${stamp}.txt`), 'x\n')
    sh('git add -A'); sh('git commit -qm fake-change')
    if (/\bpush\b/i.test(prompt)) sh(`git push -q origin HEAD:refs/heads/fake-${stamp}`)
  }

  let denial
  if (/approval/i.test(prompt)) {
    const input = { command: 'make deploy', description: 'Deploy the site' }
    toolUse('tool_3', 'Bash', input)
    const decision = await askHost('Bash', input)
    if (decision.behavior === 'allow') toolResult('tool_3', 'deployed OK')
    else {
      toolResult('tool_3', decision.message, { is_error: true })
      denial = { tool_name: 'Bash', tool_use_id: 'tool_3', tool_input: input }
    }
  }

  let showDiffReport = ''
  if (/show-diff/i.test(prompt)) {
    const tool = 'mcp__tuska__show_diff'
    const allowed = args.some((a, i) => args[i - 1] === '--allowedTools' && a === tool)
    toolUse('tool_d', tool, {})
    toolResult('tool_d', await callHostTool(tool, {}))
    showDiffReport = `\n\nShow diff: allowedInAdvance=${allowed} insideTuska=${process.env.TUSKA ?? 'unset'}`
  }

  let questionReport = ''
  if (/ask-user-question/i.test(prompt)) {
    const input = { questions: [
      { question: 'Which flavour?', header: 'Flavour', multiSelect: false, options: [{ label: 'Vanilla', description: 'Plain' }, { label: 'Mint', description: 'Fresh' }] },
      { question: 'Which toppings?', header: 'Toppings', multiSelect: true, options: [{ label: 'Nuts', description: 'Crunchy' }, { label: 'Sauce', description: 'Sweet' }] },
    ] }
    toolUse('tool_q', 'AskUserQuestion', input)
    const decision = await askHost('AskUserQuestion', input)
    if (decision.behavior === 'allow') {
      toolResult('tool_q', 'User answered')
      questionReport = `\n\nAnswers: ${JSON.stringify(decision.updatedInput.answers)}`
    } else {
      toolResult('tool_q', decision.message, { is_error: true })
      questionReport = '\n\nQuestions skipped'
    }
  }

  if (/run-command/.test(prompt)) {
    startCommand(process.env.FAKE_CLAUDE_COMMAND_PID_FILE)
    await new Promise((r) => setTimeout(r, 60_000))
  }
  if (/slow/i.test(prompt)) await new Promise((r) => setTimeout(r, 1500))
  if (/glacial/i.test(prompt)) await new Promise((r) => setTimeout(r, 4000))
  if (/endless/i.test(prompt)) await new Promise((r) => setTimeout(r, 20000))

  const portReport = /which port/i.test(prompt)
    ? `\n\nDev server: PORT=${process.env.PORT ?? 'unset'} TUSKA_PORT=${process.env.TUSKA_PORT ?? 'unset'} guard=${/port-guard\.cjs/.test(process.env.NODE_OPTIONS ?? '') ? 'loaded' : 'absent'} note=${/own dev-server port: \d+/.exec(flag('--append-system-prompt') ?? '')?.[0] ?? 'absent'}`
    : ''
  const seen = (n) => (process.env[n] === undefined ? 'absent' : 'present')
  const envReport = /which env/i.test(prompt)
    ? `\n\nEnv: secret=${seen('TUSKA_CANARY_NPM_TOKEN')} cloud=${seen('TUSKA_CANARY_AWS_SECRET')} passed=${seen('TUSKA_CANARY_PASSED')} approvalToken=${seen('TUSKA_APPROVAL_TOKEN')} path=${seen('PATH')} home=${seen('HOME')} scrub=${process.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB ?? 'unset'}`
    : ''
  const choiceReport = /which choice/i.test(prompt) ? `\n\nChoice: model ${flag('--model') ?? 'default'}, effort ${flag('--effort') ?? 'default'}` : ''
  const settingsReport = /which settings/i.test(prompt) ? `\n\nSettings sources: ${flag('--setting-sources') ?? 'default (user, project, local)'}` : ''
  const sandboxReport = /which sandbox/i.test(prompt) ? `\n\nSandbox: ${(() => { try { return JSON.parse(flag('--settings') ?? '{}').sandbox?.enabled ? 'on' : 'off' } catch { return 'off' } })()}` : ''
  const instrReport = /which instructions/i.test(prompt)
    ? `\n\nInstructions: ${/Additional instructions from the user:\n([^\n]*)/.exec(flag('--append-system-prompt') ?? '')?.[1] ?? 'none'}`
    : ''
  const verifReport = /which verification/i.test(prompt)
    ? `\n\nVerification request: ${(() => { const p = flag('--append-system-prompt') ?? ''; return !/## Verification|Verification section/.test(p) ? 'off' : /Only when the final reply/.test(p) ? 'built-in' : 'custom' })()}`
    : ''
  const reviewReport = /\[review-comments\]/i.test(prompt)
    ? `\n\n<review-comments>${JSON.stringify({ summary: 'Looks reasonable overall.', comments: [{ path: 'src/a.ts', line: 3, body: 'Why is this cached here?' }, { path: 'src/b.ts', line: 10, side: 'LEFT', body: 'This removed check is still needed.' }, { line: 5, body: 'No file given.' }] })}</review-comments>`
    : ''
  const readOnlyReport = flag('--tools') ? `\n\nRead-only: tools=${flag('--tools')} mode=${flag('--permission-mode')} approval=${flag('--permission-prompt-tool') ? 'yes' : 'no'}` : ''
  const state = /question/i.test(prompt) ? 'needs-input' : /unfinished/i.test(prompt) ? 'incomplete' : 'resolved'
  // Like the real agent, it gives a title and description only when the system prompt asks for them (the task has none yet).
  const asked = !/already has a title/.test(flag('--append-system-prompt') ?? '')
  const meta = { state, ...(!asked ? {} : { title: prompt.trim().split(/\s+/).slice(0, 3).join(' '), description: `Fake description of: ${prompt.trim()}` }) }
  // The real CLI reports each reply's token counts, which say how long the prompt cache now lasts.
  // `[cold-cache]`: hardly anything is read from the cache, as when it has been lost.
  const usage = { input_tokens: 2, cache_read_input_tokens: /\[cold-cache\]/.test(prompt) ? 1 : 100, cache_creation_input_tokens: 5, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 5 } }
  out({
    type: 'assistant',
    message: { id: `msg_${Date.now()}_${process.pid}`, usage, content: [{ type: 'text', text: `<effort-estimate>${JSON.stringify({ duration: /long/i.test(prompt) ? 'long' : 'short', reason: 'Fake estimate' })}</effort-estimate>\n\nYou said: **${prompt.trim()}**\n\nSession was ${resumed ? 'resumed' : 'new'}.${portReport}${questionReport}${showDiffReport}${envReport}${choiceReport}${settingsReport}${sandboxReport}${instrReport}${verifReport}${readOnlyReport}${imageReport}${steered.map((s) => `\n\nAlso heard: ${s}`).join('')}${reviewReport}\n\n## Verification\nRan \`ls\` and read README.md; both worked.\n\n<task-meta>${JSON.stringify(meta)}</task-meta>` }] },
    parent_tool_use_id: null,
  })
  const failing = /fail/i.test(prompt)
  account.spentUsd += turnCost
  fs.writeFileSync(accountFile, JSON.stringify(account))
  rateEvent(0) // the final reading, reflecting everything this run cost
  out({
    type: 'result', subtype: failing ? 'error_during_execution' : 'success', is_error: failing, result: failing ? 'Simulated failure' : 'done',
    duration_ms: 1234, num_turns: 3, total_cost_usd: total, permission_denials: denial ? [denial] : [],
    usage: { input_tokens: 10, output_tokens: 20 },
    model_usage_since_last_result: { 'fake-model': { costUSD: turnCost, inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 100, cacheCreationInputTokens: 5 } },
  })
  if (/\[linger\]/.test(prompt)) await new Promise((r) => setTimeout(r, 5000))
  const suggestion = /\[suggest:([^\]]*)\]/.exec(prompt)?.[1]
  if (suggestion !== undefined && flag('--prompt-suggestions') === 'true') out({ type: 'prompt_suggestion', suggestion })
}
