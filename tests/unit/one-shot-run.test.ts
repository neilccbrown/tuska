import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CODEX_MISSING } from '../../electron/backends/codex'
import { runClaudeText } from '../../electron/claudeText'
import { runHarnessText } from '../../electron/oneShot'
import { scriptBin } from '../scriptBin'
import { tmpDir } from './helpers'

const FAKE_CODEX = scriptBin(path.resolve('tests/fixtures/fake-codex.mjs'))
const saved = { codex: process.env.CODEX_BIN, claude: process.env.CLAUDE_BIN, home: process.env.CODEX_HOME }
let dir: string
beforeAll(() => { dir = tmpDir('tuska-oneshot-'); process.env.CODEX_HOME = path.join(dir, 'codex-home') })
afterEach(() => { process.env.CODEX_BIN = FAKE_CODEX })
afterAll(() => {
  for (const [k, v] of [['CODEX_BIN', saved.codex], ['CLAUDE_BIN', saved.claude], ['CODEX_HOME', saved.home]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('a one-shot prompt on Codex', () => {
  it('returns the reply of the throwaway run', async () => {
    process.env.CODEX_BIN = FAKE_CODEX
    expect(await runHarnessText('codex', 'hello there', 'haiku', 'testing')).toBe('Session was new. The request was: hello there')
  })

  it('never asks for approval and runs in the temp folder, not a checkout', async () => {
    const text = await runHarnessText('codex', 'which args', 'haiku', 'testing')
    expect(text).toMatch(/approval_policy: "never"/)
    expect(fs.realpathSync.native(text.match(/C flag: (.*)/)![1])).toBe(fs.realpathSync.native(os.tmpdir()))
  })

  it('fails with Codex’s own reason', async () => {
    // A non-zero exit is a failure even when some text came out first.
    await expect(runHarnessText('codex', 'please fail', 'haiku', 'testing')).rejects.toThrow('Codex exited with code 1')
    await expect(runHarnessText('codex', 'signed-out', 'haiku', 'testing')).rejects.toThrow('Not logged in')
  })

  it('says how to install Codex when there is none', async () => {
    process.env.CODEX_BIN = '/nonexistent/codex'
    await expect(runHarnessText('codex', 'hi', 'haiku', 'testing')).rejects.toThrow(CODEX_MISSING)
  })

  it('gives up after the timeout, saying what it was doing', async () => {
    await expect(runHarnessText('codex', 'slow', 'haiku', 'summarizing the thing', 200)).rejects.toThrow('Timed out summarizing the thing')
  })
})

describe('a one-shot prompt on Claude', () => {
  const script = (name: string, body: string) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 })
    return scriptBin(file)
  }

  it('passes the prompt on stdin with no tools and no saved session, and trims the answer', async () => {
    process.env.CLAUDE_BIN = script('claude-ok', "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log('  got '+JSON.stringify(s)+' '+process.argv.slice(2).join(' ')+'  '))")
    const text = await runClaudeText('the prompt', 'haiku', 'testing')
    expect(text).toContain('got "the prompt"')
    expect(text).toContain('-p --output-format text --model haiku --tools  --no-session-persistence')
    expect(text).toBe(text.trim())
    expect(await runHarnessText('claude', 'again', 'sonnet', 'testing')).toContain('--model sonnet')
  })

  it('reports what the process said on stderr when it fails, or its exit code', async () => {
    process.env.CLAUDE_BIN = script('claude-bad', "console.error('Invalid API key');process.exit(1)")
    await expect(runClaudeText('x', 'haiku', 'testing')).rejects.toThrow('Invalid API key')
    process.env.CLAUDE_BIN = script('claude-silent', 'process.exit(3)')
    await expect(runClaudeText('x', 'haiku', 'testing')).rejects.toThrow('Claude exited with code 3')
    process.env.CLAUDE_BIN = script('claude-empty', '')
    await expect(runClaudeText('x', 'haiku', 'testing')).rejects.toThrow('Claude exited with code 0')
  })

  it('times out, and reports a missing program', async () => {
    process.env.CLAUDE_BIN = script('claude-slow', 'setTimeout(()=>{},5000)')
    await expect(runClaudeText('x', 'haiku', 'checking progress', 150)).rejects.toThrow('Timed out checking progress')
    process.env.CLAUDE_BIN = '/nonexistent/claude'
    await expect(runClaudeText('x', 'haiku', 'testing')).rejects.toThrow(/ENOENT/)
  })
})

describe('summarizeCommand', () => {
  it('takes the first line, strips quotes and a trailing full stop, and caps the length', async () => {
    vi.resetModules()
    const reply = vi.fn()
    vi.doMock('../../electron/oneShot', () => ({ runHarnessText: reply }))
    const { summarizeCommand } = await import('../../electron/summarize')
    const req = { command: 'ls -la', harness: 'codex' as const }
    reply.mockResolvedValueOnce('"Lists the files."\nThe rest is ignored')
    expect(await summarizeCommand(req)).toBe('Lists the files')
    expect(reply).toHaveBeenCalledWith('codex', expect.stringContaining('<command>\nls -la\n</command>'), expect.any(String), 'summarizing the command', 60_000)
    reply.mockResolvedValueOnce('x'.repeat(500))
    expect((await summarizeCommand(req)).length).toBe(200)
    reply.mockResolvedValueOnce('""')
    await expect(summarizeCommand(req)).rejects.toThrow('Summarizer returned nothing')
    vi.doUnmock('../../electron/oneShot')
  })
})
