import { spawn } from 'node:child_process'
import { command } from './bin'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import type { HarnessId } from './agentEvents'
import { CODEX_MISSING, codexEnv, resolveCodex } from './backends/codex'
import { COPILOT_MISSING, copilotEnv, loadCopilotSdk, resolveCopilot, type CopilotSdk } from './backends/copilot'
import { PI_MISSING, piEnv, resolvePi } from './backends/pi'
import { runClaudeText } from './claudeText'

/** The text a Codex `exec --json` run ended with, or why it failed. Pure, so it can be tested without a Codex. */
export function codexAnswer(stdout: string): { text?: string; error?: string } {
  let text: string | undefined
  let error: string | undefined
  for (const line of stdout.split('\n')) {
    try {
      const ev = JSON.parse(line)
      if (ev?.type === 'item.completed' && ev.item?.type === 'agent_message' && typeof ev.item.text === 'string') text = ev.item.text
      else if (ev?.type === 'turn.failed') error = String(ev.error?.message ?? 'Codex reported an error')
      else if (ev?.type === 'error' && typeof ev.message === 'string') error ??= ev.message
    } catch { /* not JSON */ }
  }
  return text?.trim() ? { text: text.trim() } : { error }
}

/** One tool-less, read-only, throwaway `codex exec` in the temp folder. */
function runCodexText(prompt: string, what: string, timeoutMs: number): Promise<string> {
  const args = ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '-C', os.tmpdir(), '-c', 'approval_policy="never"', '-']
  return new Promise((resolve, reject) => {
    const child = spawn(...command(resolveCodex() ?? 'codex', args), { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], env: codexEnv(undefined, undefined) })
    let out = ''
    let err = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error(`Timed out ${what}`)) }, timeoutMs)
    child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8') })
    child.stderr.on('data', (c: Buffer) => { err = (err + c.toString('utf8')).slice(-1000) })
    child.stdin.on('error', () => {})
    child.on('error', (e) => { clearTimeout(timer); reject((e as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(CODEX_MISSING) : e) })
    child.on('close', (code) => {
      clearTimeout(timer)
      const a = codexAnswer(out)
      if (code === 0 && a.text) resolve(a.text)
      else reject(new Error(a.error ?? (err.trim() || `Codex exited with code ${code}`)))
    })
    child.stdin.end(prompt)
  })
}

/** One tool-less, throwaway `pi -p` in the temp folder, with the prompt on stdin. */
function runPiText(prompt: string, what: string, timeoutMs: number): Promise<string> {
  const args = ['-p', '--no-session', '--no-tools', '--no-mcp', '--no-context-files', '--no-skills', '--no-approve']
  return new Promise((resolve, reject) => {
    const child = spawn(...command(resolvePi() ?? 'pi', args), { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], env: piEnv(undefined, undefined) })
    let out = ''
    let err = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error(`Timed out ${what}`)) }, timeoutMs)
    child.stdout.setEncoding('utf8').on('data', (c: string) => { out += c })
    child.stderr.on('data', (c: Buffer) => { err = (err + c.toString('utf8')).slice(-1000) })
    child.stdin.on('error', () => {})
    child.on('error', (e) => { clearTimeout(timer); reject((e as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(PI_MISSING) : e) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0 && out.trim()) resolve(out.trim())
      else reject(new Error(err.trim() || (code === 0 ? 'pi gave no answer' : `pi exited with code ${code}`)))
    })
    child.stdin.end(prompt)
  })
}

/** One session with no tools (every permission request is refused), in the temp folder, that answers a single prompt. */
export async function runCopilotText(prompt: string, what: string, timeoutMs: number, loadSdk: () => Promise<CopilotSdk> = loadCopilotSdk): Promise<string> {
  const cli = resolveCopilot()
  const sdk = await loadSdk()
  const client = new sdk.CopilotClient({
    mode: 'coding-agent',
    runtime: sdk.RuntimeConnection.forSpawnedStdio({ path: cli, env: copilotEnv(undefined, undefined), workingDirectory: os.tmpdir() }),
  })
  let session: Awaited<ReturnType<typeof client.createSession>> | undefined
  try {
    await client.start()
    const auth = await client.getAuthStatus()
    if (!auth.isAuthenticated) throw new Error(`GitHub Copilot is not signed in. ${auth.statusMessage ?? 'Run `copilot login` (or `gh auth login`) in a terminal.'}`)
    session = await client.createSession({
      sessionId: randomUUID(),
      workingDirectory: os.tmpdir(),
      tools: { availableTools: [] },
      permissions: { onRequest: async () => ({ kind: 'reject', feedback: 'No tools are available for this request.' }) },
    })
    const s = session
    return await new Promise<string>((resolve, reject) => {
      let text = ''
      let error: string | undefined
      const timer = setTimeout(() => reject(new Error(`Timed out ${what}`)), timeoutMs)
      s.on((ev) => {
        if (ev.type === 'assistant.message' && typeof ev.data?.content === 'string') text = ev.data.content
        else if (ev.type === 'session.error') error = String(ev.data?.message ?? 'Copilot reported an error')
        else if (ev.type === 'session.idle') {
          clearTimeout(timer)
          if (text.trim()) resolve(text.trim())
          else reject(new Error(error ?? 'Copilot gave no answer'))
        }
      })
      s.send({ prompt }).catch((e) => { clearTimeout(timer); reject(e) })
    })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    throw !cli && /Could not resolve|not found|is required|ENOENT|Cannot find/i.test(message) ? new Error(COPILOT_MISSING) : e
  } finally {
    await session?.disconnect().catch(() => {})
    await client.stop().catch(() => {})
  }
}

/**
 * Runs a small one-shot prompt on the coding agent the project uses (so a Codex or Copilot user needs no Claude), with
 * no tools, nothing written to any checkout. `claudeModel` only applies to Claude; the others use their own default.
 */
export function runHarnessText(harness: HarnessId, prompt: string, claudeModel: string, what: string, timeoutMs = 90_000): Promise<string> {
  switch (harness) {
    case 'codex': return runCodexText(prompt, what, timeoutMs)
    case 'copilot': return runCopilotText(prompt, what, timeoutMs)
    case 'pi': return runPiText(prompt, what, timeoutMs)
    default: return runClaudeText(prompt, claudeModel, what, timeoutMs)
  }
}

