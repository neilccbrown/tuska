import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { gitDanger } from '../../electron/gitGuard'
import { git, gitDestructive } from '../../electron/planet'
import { git as agentGit } from '../../electron/agent'

describe('gitDanger', () => {
  it.each([
    ['reset', '--hard', 'HEAD~1'], ['clean', '-fdx'], ['checkout', '--', 'a.txt'], ['checkout', '-f', 'main'], ['restore', 'a'],
    ['branch', '-D', 'x'], ['push', '--force'], ['push', 'origin', '+main'], ['push', '-f'], ['push', 'origin', '--delete', 'x'],
    ['stash', 'drop'], ['gc', '--prune=now'], ['reflog', 'expire', '--all'], ['update-ref', '-d', 'refs/heads/x'],
    ['worktree', 'remove', 'w'], ['-C', '/tmp/x', 'reset', '--hard'], ['-c', 'a=b', 'clean', '-f'], ['filter-branch'], ['rm', 'a'],
  ])('refuses git %s', (...args) => expect(gitDanger(args)).toBeTruthy())

  it.each([
    ['status', '--porcelain'], ['fetch', '--prune', 'origin'], ['clone', '--bare', 'u', 'd'], ['push', 'origin', 'main'],
    ['push', '-u', 'origin', 'main'], ['clean', '-n'], ['reset', '--soft', 'HEAD~1'], ['stash', 'list'], ['branch', '--list'],
    ['checkout', 'main'], ['repack', '-a', '-d', '-q'], ['config', '--get', 'remote.origin.url'], ['pull', '--ff-only'],
  ])('allows git %s', (...args) => expect(gitDanger(args)).toBeUndefined())
})

describe('no unguarded destructive file calls', () => {
  it('electron/ and server/ only delete, write or rename through safeRm.ts', () => {
    const offenders: string[] = []
    const scan = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name)
        if (e.isDirectory()) { if (e.name !== 'node_modules') scan(f); continue }
        if (!/\.(ts|mjs|cjs|js)$/.test(e.name) || e.name === 'safeRm.ts') continue
        fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
          if (/\bfs\.(rmSync|rmdirSync|unlinkSync|renameSync|writeFileSync|appendFileSync|cpSync|copyFileSync|truncateSync)\b|\bfs\.promises\.(rm|unlink|rename|writeFile|appendFile)\b|\brm\s+-rf/.test(line) && !line.includes('// guard-ok')) offenders.push(`${f}:${i + 1}: ${line.trim()}`)
        })
      }
    }
    scan('electron'); scan('server')
    expect(offenders).toEqual([])
  })
})

describe('git helpers enforce the guard', () => {
  const repo = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'))
    return d
  }
  it('git() and the agent git() reject destructive commands without running them', async () => {
    const d = repo()
    await expect(git(d, ['reset', '--hard'])).rejects.toThrow(/destructive git command/)
    await expect(agentGit(d, ['clean', '-fd'])).rejects.toThrow(/destructive git command/)
    await expect(git(d, ['push', '--force'])).rejects.toThrow(/destructive git command/)
    fs.rmSync(d, { recursive: true })
  })
  it('still runs harmless commands, and gitDestructive bypasses the check', async () => {
    const d = repo()
    await git(d, ['init', '-q'])
    expect(await git(d, ['status', '--porcelain'])).toBe('')
    fs.writeFileSync(path.join(d, 'a'), 'x')
    await gitDestructive(d, ['clean', '-fq']) // would be refused by git()
    expect(fs.existsSync(path.join(d, 'a'))).toBe(false)
    fs.rmSync(d, { recursive: true })
  })
})
