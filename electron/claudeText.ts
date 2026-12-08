import { spawn } from 'node:child_process'
import os from 'node:os'
import { agentEnv, resolveClaude } from './agent'
import { command } from './bin'

/** Runs a small, tool-less, session-less Claude call and returns its trimmed text. Never touches any checkout. */
export function runClaudeText(prompt: string, model: string, what: string, timeoutMs = 60_000): Promise<string> {
  const bin = resolveClaude()
  const args = ['-p', '--output-format', 'text', '--model', model, '--tools', '', '--no-session-persistence']
  return new Promise((resolve, reject) => {
    const child = spawn(...command(bin, args), { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], env: agentEnv(undefined, undefined) })
    let out = ''
    let err = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error(`Timed out ${what}`)) }, timeoutMs)
    child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8') })
    child.stderr.on('data', (c: Buffer) => { err = (err + c.toString('utf8')).slice(-1000) })
    child.stdin.on('error', () => {})
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0 && out.trim()) resolve(out.trim())
      else reject(new Error(err.trim() || `Claude exited with code ${code}`))
    })
    child.stdin.end(prompt)
  })
}
