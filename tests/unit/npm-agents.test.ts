import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AgentRunner, checkClaude, validateSend, cloneRepo } from '../../electron/agent'
import { CodexBackend } from '../../electron/backends/codex'
import { resolveCopilot } from '../../electron/backends/copilot'
import { PiBackend } from '../../electron/backends/pi'
import { runClaudeText } from '../../electron/claudeText'
import { runHarnessText } from '../../electron/oneShot'
import { npmBinDir, npmGlobalInstall } from '../npmGlobal'
import { makeRepo, tmpDir } from './helpers'

// The agents installed the way many people install them, with `npm install -g`, and found on the PATH. On Windows npm puts a
// .cmd file there, which Node will not start without a shell.
describe('agents installed with npm', () => {
  const saved = { ...process.env }
  const root = tmpDir('tuska-npm-')
  const prefix = path.join(root, 'prefix')
  const binDir = npmBinDir(prefix)

  const install = (name: string, fixture: string, native = false) => npmGlobalInstall(root, name, fixture, native)

  beforeAll(() => {
    install('claude', 'fake-claude.mjs', true)
    install('codex', 'fake-codex.mjs')
    install('pi', 'fake-pi.mjs')
    install('copilot', 'fake-codex.mjs')
    process.env.PATH = [binDir, process.env.PATH].join(path.delimiter)
    for (const name of ['CLAUDE_BIN', 'CODEX_BIN', 'PI_BIN', 'COPILOT_CLI_PATH']) delete process.env[name]
  }, 120_000)
  afterAll(() => { process.env = saved })

  it('checks and asks Claude', async () => {
    expect(await checkClaude()).toEqual({ ok: true })
    expect(await runClaudeText('<command>\nls -l\n</command>', 'haiku', 'testing')).toBe('Checking what ls reports')
  })

  it('runs a Claude task, with the many-line system prompt arriving whole', async () => {
    const checkouts = path.join(root, 'checkouts')
    const cwd = await cloneRepo(checkouts, 'npm1', `file://${makeRepo()}`)
    const events: any[] = []
    await new Promise<void>((resolve) => {
      const runner = new AgentRunner((_id, ev: any) => { events.push(ev); if (ev.type === 'process_exit') resolve() })
      const v = validateSend(checkouts, { taskId: 'npm1', cwd, sessionId: '11111111-1111-4111-8111-111111111111', prompt: 'which instructions', extraInstructions: 'Say "hello" & <wave> 100%' })
      runner.send(v.taskId, v.req)
    })
    expect(events.at(-1)).toMatchObject({ type: 'process_exit', code: 0 })
    expect(events.filter((e) => e.type === 'text').map((e) => e.text).join('\n')).toContain('Instructions: Say "hello" & <wave> 100%')
  })

  it('checks and asks Codex', async () => {
    expect(await new CodexBackend().check()).toEqual({ ok: true })
    expect(await runHarnessText('codex', 'which args', 'haiku', 'testing')).toContain('approval_policy: "never"')
  })

  it('checks and asks pi', async () => {
    expect(await new PiBackend().check()).toEqual({ ok: true })
    expect(await runHarnessText('pi', 'hello', 'haiku', 'testing')).toBeTruthy()
  })

  it('gives the Copilot SDK something it can start', () => {
    const cli = resolveCopilot()!
    // As the SDK does it: a .js file is run with node, anything else is started directly.
    const [file, args] = /\.[cm]?js$/.test(cli) ? [process.execPath, [cli]] : [cli, []]
    expect(execFileSync(file, [...args, '--version'], { encoding: 'utf8' })).toBeTruthy()
  })
})
