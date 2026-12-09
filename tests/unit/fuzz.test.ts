import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { translateClaudeEvent } from '../../electron/backends/claude'
import { parseGitHubRepo } from '../../electron/github'
import { isAllowedGitUrl } from '../../electron/gitUrl'
import { loadState } from '../../electron/state'
import { applyAgentEvent } from '../../src/model/events'
import type { AgentEvent } from '../../electron/agentEvents'
import { makeTask, tmpDir } from './helpers'

// Seeded, so a failure repeats: run with FUZZ_SEED=<n> to replay, FUZZ_ROUNDS=<n> to go further.
const SEED = Number(process.env.FUZZ_SEED ?? 20260101)
const ROUNDS = Number(process.env.FUZZ_ROUNDS ?? 3000)

function rng(seed: number) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

const NASTY = ['', ' ', '\0', '\n', '..', '../..', '-', '--help', '-oProxyCommand=x', '%', '%00', '‮', 'é', '💥', 'a'.repeat(5000), '/', '\\', 'null', 'undefined', '__proto__', 'constructor', "'; rm -rf ~; '", '$(x)', '`x`', 'http://', 'https://github.com/', 'git@github.com:', 'file:///etc/passwd', 'ext::sh -c x', 'ssh://-oProxyCommand=x@h/r']

function make(rand: () => number) {
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]
  const str = (): string => (rand() < 0.5 ? pick(NASTY) : Array.from({ length: Math.floor(rand() * 20) }, () => String.fromCharCode(Math.floor(rand() * 0xd7ff))).join(''))
  const value = (depth = 0): unknown => {
    const r = rand()
    if (depth > 3 || r < 0.35) return pick([null, undefined, true, false, 0, -1, 1.5, NaN, Infinity, str(), str(), Math.floor(rand() * 1e6)])
    if (r < 0.65) return Array.from({ length: Math.floor(rand() * 4) }, () => value(depth + 1))
    const o: Record<string, unknown> = {}
    for (let i = Math.floor(rand() * 5); i > 0; i--) o[pick(['type', 'subtype', 'message', 'content', 'text', 'name', 'input', 'id', 'tool_use_id', 'result', 'is_error', 'usage', 'model', 'session_id', 'rate_limit_info', 'unifiedWindows', 'utilization', 'resetsAt', 'permission_denials', 'total_cost_usd', str()])] = value(depth + 1)
    return o
  }
  return { pick, str, value, rand }
}

describe('fuzzing', () => {
  it('parseGitHubRepo only ever returns a plain owner and repository, or nothing', () => {
    const { pick, str } = make(rng(SEED))
    for (let i = 0; i < ROUNDS; i++) {
      const url = pick(['https://github.com/', 'git@github.com:', 'ssh://git@github.com/', 'http://user@github.com/', '']) + str() + '/' + str() + pick(['', '.git', '/', '/x'])
      const r = parseGitHubRepo(url)
      if (r) {
        expect(r.owner, url).toMatch(/^[A-Za-z0-9_.-]{1,100}$/)
        expect(r.repo, url).toMatch(/^[A-Za-z0-9_.-]{1,100}$/)
        expect(['.', '..']).not.toContain(r.owner)
        expect(['.', '..']).not.toContain(r.repo)
      }
    }
  })

  it('isAllowedGitUrl never accepts an option, whitespace, a NUL, or a scheme git would run a program for', () => {
    const { pick, str } = make(rng(SEED + 1))
    for (let i = 0; i < ROUNDS; i++) {
      const url = pick(['', 'https://', 'ssh://', 'git@h:', 'file://', 'ext::', 'git://', '-', 'http://', 'ftp://']) + pick(['', str(), 'host/' + str(), 'u@' + str() + ':' + str()])
      if (isAllowedGitUrl(url, {})) {
        expect(url, url).not.toMatch(/^-/)
        expect(url, url).not.toMatch(/[\s\0]/)
        expect(url, url).toMatch(/^(https|ssh):\/\/|^[A-Za-z0-9_][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*:/i)
        expect(url, url).not.toMatch(/^(file|git|ext):/i)
        // The host cannot start an option for ssh, whatever came before it.
        if (/^(https|ssh):\/\//i.test(url)) expect(new URL(url).hostname, url).toMatch(/^(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:.]+\])$/)
      }
    }
  })

  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules() })

  it('safeRm refuses anything outside the allowed folder, however the path is dressed up', async () => {
    // Everything this can name lives inside one throwaway folder: a target that got through would take a bystander in
    // there with it, never anything of the developer's. (Do not add `/`, the home folder or `..` past `base` here.)
    const base = fs.realpathSync(tmpDir('tuska-fuzz-'))
    const root = path.join(base, 'allowed')
    const outside = path.join(base, 'outside')
    fs.mkdirSync(root)
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'precious'), 'x')
    // safeRm always allows the system temp folder and the data folder; make those the allowed folder, so that its
    // neighbour (which is also in the real temp folder) is truly outside, in a fresh copy of the module.
    vi.stubEnv('TMPDIR', root); vi.stubEnv('TEMP', root); vi.stubEnv('TMP', root); vi.stubEnv('TUSKA_DATA', root)
    vi.resetModules()
    const { safeRm } = await import('../../electron/safeRm')
    const { pick, str } = make(rng(SEED + 2))
    const inBase = (s: string) => s.replace(/\.\.|[/\\\0]/g, '_') // a name that cannot climb out of `base`
    for (let i = 0; i < 500; i++) {
      const target = pick([
        outside,
        outside + '/',
        base,
        path.join(root, '..', 'outside'),
        path.join(root, inBase(str()), '..', '..', 'outside'),
        path.join(outside, inBase(str())),
        path.join(outside, '.', '..', 'outside'),
        path.join(base, inBase(str())),
        inBase(str()), // relative: refused for that
      ])
      try { safeRm(target) } catch { /* refused, as it should be */ }
      expect(fs.existsSync(path.join(outside, 'precious')), `after safeRm(${JSON.stringify(target)})`).toBe(true)
    }
    fs.mkdirSync(path.join(root, 'inside'))
    safeRm(path.join(root, 'inside')) // and what is inside the allowed folder can still go
    expect(fs.existsSync(path.join(root, 'inside'))).toBe(false)
    fs.rmSync(base, { recursive: true, force: true })
  })

  it('loadState returns an object\'s text or nothing, whatever the file holds', () => {
    const dir = tmpDir('tuska-fuzz-state-')
    const { pick, str, value, rand } = make(rng(SEED + 3))
    for (let i = 0; i < 300; i++) {
      const file = path.join(dir, `s${i}.json`)
      const text = pick([JSON.stringify(value()) ?? 'undefined', str(), (JSON.stringify(value()) ?? '').slice(0, Math.floor(rand() * 40)), '', '{'])
      fs.writeFileSync(file, text)
      const got = loadState(file)
      if (got !== null) {
        const parsed = JSON.parse(got)
        expect(typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed), text).toBe(true)
      }
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('whatever an agent prints, translating it and applying it to a task never throws', () => {
    const { pick, str, value } = make(rng(SEED + 4))
    const types = ['system', 'assistant', 'user', 'result', 'rate_limit_event', 'prompt_suggestion', 'stream_event', str()]
    for (let i = 0; i < ROUNDS; i++) {
      const ev = pick([value(), { type: pick(types), subtype: pick(['init', 'success', 'error', str()]), ...(value() as object) }, { type: pick(types), message: { content: [value(), value()] }, ...(value() as object) }])
      let events: AgentEvent[] = []
      expect(() => { events = translateClaudeEvent(ev) }, JSON.stringify(ev)?.slice(0, 300)).not.toThrow()
      const task = makeTask({ status: pick(['running', 'done', 'error', 'awaiting-input', 'background'] as const) })
      for (const e of events) expect(() => applyAgentEvent(task, e), JSON.stringify(e)?.slice(0, 300)).not.toThrow()
    }
  })
})
