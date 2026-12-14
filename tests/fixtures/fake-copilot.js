/**
 * A stand-in for the Copilot CLI as the Copilot SDK drives it, selected with COPILOT_CLI_PATH: JSON-RPC on stdin and
 * stdout, enough of it to say whether anyone is signed in, list a model and run a session whose every reply says which
 * model and effort it was asked for. Named .js, not .mjs, because the SDK runs only a .js file with Node.
 * COPILOT_FAKE_SIGNED_OUT=1 makes it report that nobody is.
 */
const signedOut = !!process.env.COPILOT_FAKE_SIGNED_OUT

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
const event = (sessionId, type, data) => send({ method: 'session.event', params: { sessionId, event: { id: `${type}-${Date.now()}`, parentId: null, timestamp: new Date().toISOString(), type, data } } })

function session(method, params) {
  if (method === 'session.create' || method === 'session.resume') {
    sessions[params.sessionId] = params
    return { sessionId: params.sessionId, capabilities: {} }
  }
  if (method === 'session.send') {
    // The SDK sends the effort grouped with the other inference settings.
    const { model = 'default', inference: { reasoningEffort = 'default' } = {} } = sessions[params.sessionId]
    setImmediate(() => {
      event(params.sessionId, 'assistant.message', { messageId: 'm1', content: `Copilot was asked for model ${model} at effort ${reasoningEffort}.` })
      event(params.sessionId, 'session.idle', {})
    })
    return { messageId: 'm1' }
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
    if (method in results) send({ id, result: results[method] })
    else if (method.startsWith('session.')) send({ id, result: session(method, params) })
    else send({ id, error: { code: -32601, message: `Unhandled method ${method}` } })
  }
})
process.stdin.on('end', () => process.exit(0))
