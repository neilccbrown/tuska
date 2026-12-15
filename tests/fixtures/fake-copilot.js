/**
 * A stand-in for the Copilot CLI as the Copilot SDK drives it, selected with COPILOT_CLI_PATH: JSON-RPC on stdin and
 * stdout, enough of it to say whether anyone is signed in, list a model and run a session whose every reply says which
 * model and effort it was asked for. Named .js, not .mjs, because the SDK runs only a .js file with Node.
 * COPILOT_FAKE_SIGNED_OUT=1 makes it report that nobody is.
 * A prompt containing "run-command" starts a command that never ends (its id goes in COPILOT_FAKE_COMMAND_PID_FILE) and
 * stays busy; any other prompt is answered at once.
 * A prompt containing "show-diff" asks the client to run the session's show_diff tool (an `external_tool.requested` event, as
 * the runtime does for a tool the client supplied) and reports the tools the session was created with and what came back.
 * COPILOT_FAKE_DEAF=1 makes it ignore every request to stop: it answers no abort, detach or shutdown. (It still goes when
 * its stdin closes, so that a test cannot leave it behind.)
 */
const signedOut = !!process.env.COPILOT_FAKE_SIGNED_OUT
const deaf = !!process.env.COPILOT_FAKE_DEAF
let stopCommand = () => {}

const send = (message) => {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message })
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
}

const results = {
  connect: { ok: true, protocolVersion: 4, version: '0.0.0-fake' },
  'auth.getStatus': signedOut ? { isAuthenticated: false, statusMessage: 'Fake Copilot has nobody signed in.' } : { isAuthenticated: true },
  'account.getQuota': { quotaSnapshots: {} },
  'models.list': { models: [{ id: 'fake-gpt', name: 'Fake GPT', capabilities: { supports: { reasoningEffort: true }, limits: {} }, supportedReasoningEfforts: ['low', 'high'] }] },
  'runtime.shutdown': {},
}

// What each session was created or resumed with.
const sessions = {}
let events = 0
const emit = (sessionId, type, data) => send({ method: 'session.event', params: { sessionId, event: { id: `event-${++events}`, parentId: null, timestamp: new Date().toISOString(), type, data } } })

/** Answers to external tool calls, by request id. */
const toolAnswers = new Map()

async function run(sessionId, prompt) {
  if (prompt.includes('show-diff')) {
    const tools = (sessions[sessionId].tools?.definitions ?? []).map((t) => `${t.name}${t.skipPermission ? '(no prompt)' : ''}`).join(',')
    const answered = new Promise((resolve) => toolAnswers.set('r1', resolve))
    emit(sessionId, 'external_tool.requested', { requestId: 'r1', sessionId, toolCallId: 'tc1', toolName: 'show_diff', arguments: {} })
    const result = await Promise.race([answered, new Promise((r) => setTimeout(() => r('no answer'), 5000))])
    emit(sessionId, 'assistant.message', { messageId: 'm2', content: `Show diff: tools=${tools} result=${result}` })
    return emit(sessionId, 'session.idle', {})
  }
  if (prompt.includes('run-command')) {
    const { startCommand } = await import('./run-command.mjs')
    emit(sessionId, 'tool.execution_start', { toolCallId: 'c', toolName: 'bash', arguments: { command: 'sleep forever' } })
    stopCommand = startCommand(process.env.COPILOT_FAKE_COMMAND_PID_FILE)
    return
  }
  // The SDK sends the effort grouped with the other inference settings.
  const { model = 'default', inference: { reasoningEffort = 'default' } = {} } = sessions[sessionId]
  emit(sessionId, 'assistant.message', { messageId: 'm1', content: `Copilot was asked for model ${model} at effort ${reasoningEffort}.` })
  emit(sessionId, 'session.idle', {})
}

/** The answer to a request about a session, or undefined to leave it unanswered. */
function session(method, params) {
  if (method === 'session.create' || method === 'session.resume') {
    sessions[params.sessionId] = params
    return { sessionId: params.sessionId, capabilities: {} }
  }
  if (method === 'session.send') {
    setImmediate(() => run(params.sessionId, params.prompt))
    return { messageId: 'm1' }
  }
  if (method === 'session.tools.handlePendingToolCall') toolAnswers.get(params.requestId)?.(params.result ?? `error: ${params.error}`)
  if (deaf && (method === 'session.abort' || method === 'session.detach')) return
  if (method === 'session.abort') {
    stopCommand()
    setImmediate(() => emit(params.sessionId, 'session.idle', { aborted: true }))
  }
  return { success: true } // anything else about a session (leaving it, registering interest in events)
}

let buffer = Buffer.alloc(0)
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const headerEnd = buffer.indexOf('\r\n\r\n')
    if (headerEnd < 0) return
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, headerEnd).toString())?.[1])
    const end = headerEnd + 4 + length
    if (buffer.length < end) return
    const { id, method, params } = JSON.parse(buffer.subarray(headerEnd + 4, end).toString())
    buffer = buffer.subarray(end)
    if (id === undefined) continue
    if (deaf && method === 'runtime.shutdown') continue
    if (method in results) send({ id, result: results[method] })
    else if (method.startsWith('session.')) {
      const result = session(method, params)
      if (result) send({ id, result })
    }
    else send({ id, error: { code: -32601, message: `Unhandled method ${method}` } })
  }
})
process.stdin.on('end', () => { stopCommand(); process.exit(0) })
