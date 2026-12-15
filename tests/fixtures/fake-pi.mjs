#!/usr/bin/env node
/**
 * A stand-in for the `pi` CLI, selected with PI_BIN, for tests. It answers `--version`, `--list-models`, `-p` (a one-shot
 * prompt on stdin) and `--mode rpc`, following the records pi 1.8 sends. It really loads the extension it is given, so a
 * "run X" prompt goes through the same approval gate that real pi would run.
 *
 * Magic words in the prompt:
 *   "run <cmd>"   - calls the bash tool with <cmd> (after asking the gate), without really running it
 *   "which args"  - the reply lists how it was started
 *   "which env"   - the reply lists which canary environment variables it can see
 *   "show-diff"  - calls the extension's own show_diff tool (after the gate), which asks the app to open the diff
 *   "edit"        - calls the edit tool on a.txt, with a patch
 *   "dialog"      - another extension asks a question first; the reply says what came back
 *   "slow"        - waits until told to abort (or ~5s)
 *   "ignore-stop" - never finishes, and ignores being told to stop
 *   "fail"        - the model returns an error
 *   "retry-ok"    - an error that pi retries successfully
 *   "refuse"      - the prompt command itself fails, as with no API key
 *   "/hello"      - a command of pi's own: handled without a model run
 *   "crash"       - exits non-zero without a result
 * PI_FAKE_MODE: "no-models" (nobody signed in), "no-gate" (the extension never announces itself), "bad-extension" (exits
 * at startup).
 */
import fs from 'node:fs'

const args = process.argv.slice(2)
const mode = process.env.PI_FAKE_MODE
const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)

if (args[0] === '--version') { console.log('0.0.0-fake'); process.exit(0) }
if (args[0] === '--list-models') {
  console.log(mode === 'no-models' ? 'No models available. Use /login to log into a provider via OAuth or API key.' : 'provider  model\nfake      fake-model')
  process.exit(0)
}

if (args.includes('-p')) {
  const prompt = fs.readFileSync(0, 'utf8')
  if (/please fail/.test(prompt)) { console.error('The model is unavailable'); process.exit(1) }
  if (/say nothing/.test(prompt)) process.exit(0)
  if (/slow/.test(prompt)) await new Promise((r) => setTimeout(r, 3000))
  console.log(/which args/.test(prompt) ? args.join(' ') : `The request was: ${prompt.trim()}`)
  process.exit(0)
}

if (mode === 'bad-extension') { console.error('Error: Failed to load extension'); process.exit(1) }

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const pending = new Map()
let nextId = 0
const dialog = (request) => new Promise((resolve) => {
  const id = `ui-${++nextId}`
  pending.set(id, resolve)
  out({ type: 'extension_ui_request', id, ...request })
})
const ctx = {
  ui: {
    notify: (message) => out({ type: 'extension_ui_request', id: `ui-${++nextId}`, method: 'notify', message }),
    select: async (title, options) => (await dialog({ method: 'select', title, options })).value,
  },
}

// Load the extension as pi would.
const handlers = {}
const tools = {}
if (value('--extension')) {
  const extension = await import(`data:text/javascript,${encodeURIComponent(fs.readFileSync(value('--extension'), 'utf8'))}`)
  extension.default({ on: (name, fn) => { handlers[name] = fn }, registerTool: (t) => { tools[t.name] = t } })
}

const sessionId = value('--session-id')
const marker = `${process.cwd()}/.git/fake-pi-${sessionId}`
const resumed = fs.existsSync(marker)
if (!resumed) console.error(`Warning: No project session found with id '${sessionId}'; creating a new session with that id.`)
if (mode !== 'no-gate') handlers.session_start?.({}, ctx)

const usage = { input: 1000, output: 20, cacheRead: 5, cacheWrite: 0, cost: { total: 0.01 } }
const reply = (content, stopReason = 'stop', extra = {}) => out({ type: 'message_end', message: { role: 'assistant', content, usage, stopReason, ...extra } })

async function tool(id, toolName, input, result) {
  reply([{ type: 'toolCall', id, name: toolName, arguments: input }], 'toolUse')
  out({ type: 'tool_execution_start', toolCallId: id, toolName, args: input })
  const verdict = await handlers.tool_call({ toolName, input }, ctx)
  out({ type: 'tool_execution_end', toolCallId: id, toolName, isError: !!verdict?.block, result: verdict?.block ? { content: [{ type: 'text', text: verdict.reason }], details: {} } : result })
  return verdict
}

let aborted = () => {}
let ignoreStop = false
/** Messages sent mid-run (`steer`). One also ends the wait of "slow". */
const steered = []

async function prompt(id, message, images = []) {
  if (/refuse/.test(message)) return out({ id, type: 'response', command: 'prompt', success: false, error: 'No API key found for the selected model.' })
  if (/^\/hello/.test(message)) {
    ctx.ui.notify('Hello from a pi command')
    return out({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'handled' } })
  }
  out({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } })
  if (/crash/.test(message)) { console.error('pi fell over'); process.exit(2) }
  if (/ignore-stop/.test(message)) { ignoreStop = true; reply([{ type: 'text', text: 'Waiting' }]); return void setInterval(() => {}, 1000) }
  if (/slow/.test(message)) {
    reply([{ type: 'text', text: 'Waiting' }])
    await new Promise((r) => { aborted = r; setTimeout(r, 5000) })
  }
  const notes = []
  if (/dialog/.test(message)) notes.push(`The dialog got ${JSON.stringify(await dialog({ method: 'confirm', title: 'Really?', message: '' }))}.`)
  const command = /\brun (.+)/.exec(message)?.[1]
  if (command) {
    const verdict = await tool('call_run', 'bash', { command }, { content: [{ type: 'text', text: 'ran it\n' }] })
    notes.push(verdict?.block ? 'The command was refused.' : 'The command was allowed.')
  }
  if (/show-diff/.test(message)) {
    const verdict = await handlers.tool_call({ toolName: 'show_diff', input: {} }, ctx)
    if (!verdict?.block) await tools.show_diff.execute('call_diff', {}, undefined, undefined, ctx)
    notes.push(verdict?.block ? 'show_diff was refused.' : 'show_diff ran.')
  }
  if (/\bedit\b/.test(message)) await tool('call_edit', 'edit', { path: 'a.txt', edits: [{ oldText: 'one', newText: 'two' }] }, { content: [{ type: 'text', text: 'Edited a.txt' }], details: { patch: '--- a.txt\n+++ a.txt\n@@ -1,1 +1,1 @@\n-one\n+two\n' } })
  if (/\bfail\b/.test(message)) { reply([], 'error', { errorMessage: 'The model is unavailable' }); return out({ type: 'agent_settled' }) }
  if (/retry-ok/.test(message)) reply([], 'error', { errorMessage: '529 overloaded' })
  if (/which args/.test(message)) notes.push(`Args: ${args.filter((a) => !a.includes('\n')).join(' ')}\nCwd: ${process.cwd()}\nInstructions mention task-meta: ${/task-meta/.test(value('--append-system-prompt') ?? '')}`)
  if (images.length) notes.push(`Saw ${images.length} image(s): ${images.map((i) => `${i.type} ${i.mimeType} ${Buffer.from(i.data, 'base64').length} bytes`).join(', ')}.`)
  if (/which env/.test(message)) notes.push(['PI_CODING_AGENT_DIR', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN', 'PORT'].map((k) => `${k}: ${process.env[k] === undefined ? 'unset' : 'set'}`).join('\n'))
  notes.push(...steered.splice(0).map((s) => `Also heard: ${s}.`))
  fs.writeFileSync(marker, '')
  reply([{ type: 'thinking', thinking: 'Thinking it over' }, { type: 'text', text: [`Session was ${resumed ? 'resumed' : 'new'}.`, ...notes, `The request was: ${message.trim()}`].join(' ') }])
  out({ type: 'agent_settled' })
}

let buf = ''
process.stdin.setEncoding('utf8').on('data', (chunk) => {
  buf += chunk
  let nl
  while ((nl = buf.indexOf('\n')) >= 0) {
    const record = JSON.parse(buf.slice(0, nl))
    buf = buf.slice(nl + 1)
    if (record.type === 'get_state') out({ id: record.id, type: 'response', command: 'get_state', success: true, data: { model: mode === 'no-models' ? { id: 'unknown', provider: 'unknown' } : { id: 'fake-model', provider: 'fake' } } })
    else if (record.type === 'get_available_models') out({ id: record.id, type: 'response', command: 'get_available_models', success: true, data: { models: mode === 'no-models' ? [] : [{ provider: 'fake', id: 'fake-model', reasoning: true, thinkingLevelMap: { minimal: null, max: 'max' } }, { provider: 'fake', id: 'plain', reasoning: false }] } })
    else if (record.type === 'prompt') void prompt(record.id, record.message, record.images)
    else if (record.type === 'extension_ui_response') pending.get(record.id)?.(record.cancelled ? { cancelled: true } : { value: record.value })
    else if (record.type === 'abort') aborted()
    else if (record.type === 'steer') { steered.push(record.message); out({ id: record.id, type: 'response', command: 'steer', success: true }); aborted() }
  }
})
process.stdin.on('end', () => { if (!ignoreStop) setTimeout(() => process.exit(0), 20) })
