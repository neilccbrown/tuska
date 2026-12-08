import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { cloneRepo } from '../../electron/agent'
import { DevServerRunner, validateRunStart, type DevServerEvent } from '../../electron/devserver'
import { suggestRunCommands, type RepoFiles } from '../../electron/setup'
import { makeRepo, tmpDir } from './helpers'

const files = (names: string[], pkg?: object): RepoFiles => ({ has: (f) => names.includes(f), packageJson: () => pkg })

describe('suggestRunCommands', () => {
  it('suggests the wrapper first for Gradle, then plain gradle', () => {
    expect(suggestRunCommands(files(['gradlew', 'build.gradle.kts']))).toEqual(['./gradlew run', 'gradle run'])
    expect(suggestRunCommands(files(['build.gradle']))).toEqual(['gradle run'])
  })
  it('recognises other build tools', () => {
    expect(suggestRunCommands(files(['pom.xml']))).toEqual(['mvn compile exec:java'])
    expect(suggestRunCommands(files(['Cargo.toml']))).toEqual(['cargo run'])
    expect(suggestRunCommands(files(['go.mod']))).toEqual(['go run .'])
    expect(suggestRunCommands(files(['Makefile', 'main.py']))).toEqual(['make run', 'python3 main.py'])
  })
  it('suggests the start script of a Node program, but not of a web app (that is a dev server)', () => {
    expect(suggestRunCommands(files(['package.json'], { scripts: { start: 'node a.js' } }), 'pnpm')).toEqual(['pnpm start'])
    expect(suggestRunCommands(files(['package.json'], { dependencies: { vite: '1' }, scripts: { start: 'vite' } }))).toEqual([])
  })
  it('suggests nothing for an unrecognised project', () => {
    expect(suggestRunCommands(files(['README.md']))).toEqual([])
  })
})

describe('validateRunStart', () => {
  it('rejects a bad task id and a multi-line command', () => {
    expect(() => validateRunStart('/tmp/x', { taskId: '../x', cwd: '/tmp/x/a', command: 'ls' })).toThrow()
    expect(() => validateRunStart('/tmp/x', { taskId: 't1', cwd: '/elsewhere', command: 'ls' })).toThrow()
  })
})

describe('DevServerRunner as a run-command runner', () => {
  let origin: string, root: string, cwd: string
  const runners: DevServerRunner[] = []
  beforeAll(async () => { origin = makeRepo(); root = tmpDir('tuska-run-'); cwd = await cloneRepo(root, 't1', `file://${origin}`) })
  afterEach(() => { runners.splice(0).forEach((r) => r.killAll()) })
  afterAll(() => { fs.rmSync(origin, { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true }) })

  function runner() {
    const events: DevServerEvent[] = []
    const r = new DevServerRunner((_id, ev) => events.push(ev), { kind: 'run' })
    runners.push(r)
    const end = async () => {
      const stop = Date.now() + 10000
      while (!events.some((e) => e.status !== 'running')) { if (Date.now() > stop) throw new Error('did not end'); await new Promise((r) => setTimeout(r, 25)) }
      return events.find((e) => e.status !== 'running')!
    }
    return { r, events, end }
  }

  it('reports running at once, with no port, and stopped on a clean exit with the output', async () => {
    const { r, events, end } = runner()
    r.start('t1', { cwd, command: 'echo hello run' })
    expect(events[0]).toMatchObject({ type: 'run_command', status: 'running' })
    const e = await end()
    expect(e).toMatchObject({ type: 'run_command', status: 'stopped', code: 0 })
    expect(e.log).toContain('hello run')
    expect(r.runningIds()).toEqual([])
  })

  it('reports failed with the exit code', async () => {
    const { r, end } = runner()
    r.start('t1', { cwd, command: `node -e "console.error('bad'); process.exit(4)"` })
    expect(await end()).toMatchObject({ status: 'failed', code: 4 })
  })

  it('can be run again after it ends, and can be stopped while running', async () => {
    const { r, events, end } = runner()
    r.start('t1', { cwd, command: 'node -e ""' })
    await end()
    events.length = 0
    r.start('t1', { cwd, command: 'node -e "setTimeout(()=>{}, 30000)"' })
    expect(r.runningIds()).toEqual(['t1'])
    r.start('t1', { cwd, command: 'echo second' }) // already running: ignored
    r.stop('t1')
    expect(await end()).toMatchObject({ status: 'stopped' })
  })

  it('does not set a port for the command', async () => {
    const { r, end } = runner()
    r.start('t1', { cwd, command: `node -e "console.log('port=[' + (process.env.PORT || '') + ']')"` })
    expect((await end()).log).toContain('port=[]')
  })
})
