import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { devDataDir } from '../../server/dataDir'
import { freePorts } from '../../scripts/free-ports.mjs'
import { tmpDir } from './helpers'

const REPO = fileURLToPath(new URL('../..', import.meta.url))

describe('devDataDir', () => {
  const home = path.resolve('/home/u')
  it('is the shared folder outside a Tuska task', () => {
    expect(devDataDir('/c/task-1', {}, home)).toBe(path.join(home, '.tuska-dev'))
    expect(devDataDir('/c/task-1', { TUSKA_PORT: '' }, home)).toBe(path.join(home, '.tuska-dev'))
  })
  it('is a folder of its own inside a task, the same each time, and different for each checkout', () => {
    const dir = devDataDir('/c/task-1', { TUSKA_PORT: '5412' }, home)
    expect(path.dirname(dir)).toBe(path.join(home, '.tuska-dev-tasks'))
    expect(path.basename(dir)).toMatch(/^task-1-[0-9a-f]{8}$/)
    expect(devDataDir('/c/task-1/', { TUSKA_PORT: '5999' }, home)).toBe(dir)
    expect(devDataDir('/other/task-1', { TUSKA_PORT: '5412' }, home)).not.toBe(dir)
  })
  it('can be overridden with TUSKA_DATA', () => {
    expect(devDataDir('/c/task-1', { TUSKA_DATA: '/d', TUSKA_PORT: '5412' }, home)).toBe('/d')
  })
})

it('a dev backend started inside a task leaves the main data folder alone', async () => {
  const home = tmpDir('tuska-devdata-')
  const [port] = await freePorts(1)
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, TUSKA_PORT: '5412', TUSKA_SERVER_PORT: String(port) }
  delete env.TUSKA_DATA
  delete env.NODE_OPTIONS
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/dev-server.ts'], { cwd: REPO, env })
  try {
    let out = ''
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', (c) => { out += c; if (out.includes('data: ')) resolve() })
      child.stderr.on('data', (c) => { out += c })
      child.on('exit', () => reject(new Error(out)))
    })
    const expected = devDataDir(REPO, env, home)
    expect(out).toContain(`data: ${expected}`)
    const res = await fetch(`http://127.0.0.1:${port}/api/state`, { method: 'PUT', headers: { 'x-tuska': '1' }, body: '{}' })
    expect(res.status).toBeLessThan(300)
    expect(fs.existsSync(path.join(expected, 'state.json'))).toBe(true)
    expect(fs.existsSync(path.join(home, '.tuska-dev'))).toBe(false)
  } finally {
    child.kill()
  }
})
