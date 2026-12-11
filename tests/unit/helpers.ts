import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { it } from 'vitest'
import type { ChatMessage, Task } from '../../src/model/types'

export function makeTask(over: Partial<Task> = {}): Task {
  return { id: 't', name: 'Task 1', status: 'running', sessionId: 's', sessionStarted: false, messages: [], draft: '', ...over }
}

export const tools = (task: Task) => task.messages.filter((m): m is Extract<ChatMessage, { kind: 'tool' }> => m.kind === 'tool')

export function tmpDir(prefix = 'tuska-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

const git = (cwd: string, cmd: string) => execSync(`git ${cmd}`, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })

/**
 * Whether this machine lets a program create a symbolic link to a file. Windows only does unless Developer Mode is on or
 * the program runs as an administrator (CI's runners do). Tests that need a file symlink use `symlinkIt`, so they are skipped
 * where it cannot be made, not failed. (A link to a folder can be a junction on Windows, which needs no privilege.)
 */
export const canSymlink: boolean = (() => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tuska-symlink-probe-'))
  try {
    fs.writeFileSync(path.join(d, 'target'), '')
    fs.symlinkSync(path.join(d, 'target'), path.join(d, 'link'))
    return true
  } catch { return false } finally { fs.rmSync(d, { recursive: true, force: true }) }
})()

export const symlinkIt = canSymlink ? it : it.skip

/** A small committed repository to clone from; returns its path (use `file://` + path to clone it). */
export function makeRepo(): string {
  const dir = tmpDir('tuska-repo-')
  git(dir, 'init -q')
  fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n')
  git(dir, 'add -A')
  git(dir, 'commit -qm init')
  return dir
}

export { git }
