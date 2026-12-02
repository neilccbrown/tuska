import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChatMessage, Task } from '../../src/model/types'

export function makeTask(over: Partial<Task> = {}): Task {
  return { id: 't', name: 'Task 1', status: 'running', sessionId: 's', sessionStarted: false, messages: [], draft: '', ...over }
}

export const tools = (task: Task) => task.messages.filter((m): m is Extract<ChatMessage, { kind: 'tool' }> => m.kind === 'tool')

export function tmpDir(prefix = 'future-ide-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

const git = (cwd: string, cmd: string) => execSync(`git ${cmd}`, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })

/** A small committed repository to clone from; returns its path (use `file://` + path to clone it). */
export function makeRepo(): string {
  const dir = tmpDir('future-ide-repo-')
  git(dir, 'init -q')
  fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n')
  git(dir, 'add -A')
  git(dir, 'commit -qm init')
  return dir
}

export { git }
