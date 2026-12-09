import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadState } from '../../electron/state'
import { finishStopping, hasStragglers, killStragglers, stopAgent } from '../../electron/setup'
import { tmpDir } from './helpers'

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async (cond: () => boolean, ms = 10_000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return cond() }
const posix = process.platform !== 'win32'

describe('loadState', () => {
  const dir = tmpDir('tuska-state-')
  it.each([['null', 'null'], ['a list', '[1,2]'], ['a string', '"x"'], ['a number', '5'], ['a boolean', 'true']])('sets aside %s, which is JSON but not a state', (_n, text) => {
    const file = path.join(dir, `s-${_n.replace(/\W/g, '')}.json`)
    fs.writeFileSync(file, text)
    expect(loadState(file)).toBeNull()
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.readdirSync(dir).some((f) => f.startsWith(path.basename(file) + '.corrupt-'))).toBe(true)
  })
  it('keeps an object, even an empty one or one from the future', () => {
    const file = path.join(dir, 'ok.json')
    fs.writeFileSync(file, '{}'); expect(loadState(file)).toBe('{}')
    fs.writeFileSync(file, '{"version":9999,"x":[1]}'); expect(loadState(file)).toBe('{"version":9999,"x":[1]}')
  })
})

describe.runIf(posix)('stopAgent', () => {
  const children: ChildProcess[] = []
  const stubborn = () => {
    const c = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] })
    children.push(c)
    return new Promise<ChildProcess>((resolve) => c.stdout!.once('data', () => resolve(c)))
  }
  afterEach(() => { for (const c of children.splice(0)) try { c.kill('SIGKILL') } catch { /* gone */ } })

  it('kills a program that ignores the request, once its grace is up', async () => {
    const c = await stubborn()
    const exited = new Promise((r) => c.once('exit', (code, sig) => r(sig)))
    stopAgent(c, undefined, 300)
    expect(await exited).toBe('SIGKILL')
  })
  it('leaves one that stops of its own accord alone, and does not kill late', async () => {
    const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    children.push(c)
    const exited = new Promise((r) => c.once('exit', (code, sig) => r(sig)))
    stopAgent(c, undefined, 300)
    expect(await exited).toBe('SIGTERM')
  })
  it('killStragglers kills what ignored the request at once', async () => {
    const c = await stubborn()
    const exited = new Promise((r) => c.once('exit', (code, sig) => r(sig)))
    stopAgent(c, undefined, 60_000)
    killStragglers()
    expect(await exited).toBe('SIGKILL')
  })
})

describe.runIf(posix)('finishStopping', () => {
  it('waits for what stops of its own accord, kills what does not, and resolves once none is left', async () => {
    const polite = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 200)); console.log('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] })
    const rude = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] })
    await Promise.all([polite, rude].map((c) => new Promise((r) => c.stdout!.once('data', r))))
    const result = (c: ChildProcess) => new Promise<string>((r) => c.once('exit', (code, sig) => r(`${code}/${sig}`)))
    const [politeEnd, rudeEnd] = [result(polite), result(rude)]
    stopAgent(polite, undefined, 60_000)
    stopAgent(rude, undefined, 60_000)
    expect(hasStragglers()).toBe(true)
    await finishStopping(1500)
    expect(await politeEnd).toBe('0/null') // it was allowed to finish what it was doing
    expect(await rudeEnd).toBe('null/SIGKILL')
    expect(hasStragglers()).toBe(false)
  })
  it('resolves at once when nothing was asked to stop', async () => { await finishStopping(5000) })
})

describe('watchdog', () => {
  const dog = path.resolve('electron/watchdog.cjs')
  const spawned: number[] = []
  afterEach(() => { for (const p of spawned.splice(0)) try { process.kill(p, 'SIGKILL') } catch { /* gone */ } })

  /** A stand-in for the app: starts a victim and a watchdog over it, then reports both ids. */
  const startApp = async () => {
    const script = `
      const { spawn } = require('node:child_process')
      const victim = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      const dog = spawn(process.execPath, [${JSON.stringify(dog)}, String(process.pid), String(victim.pid)], { stdio: 'ignore' })
      console.log(JSON.stringify({ victim: victim.pid, dog: dog.pid }))
      setInterval(() => {}, 1000)`
    const app = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] })
    spawned.push(app.pid!)
    const ids = await new Promise<{ victim: number; dog: number }>((resolve) => app.stdout!.once('data', (d) => resolve(JSON.parse(String(d)))))
    spawned.push(ids.victim, ids.dog)
    return { app, ...ids }
  }

  it('kills what the app started when the app is killed, then ends itself', async () => {
    const { app, victim, dog: dogPid } = await startApp()
    expect(alive(victim)).toBe(true)
    app.kill('SIGKILL')
    expect(await until(() => !alive(victim))).toBe(true)
    expect(await until(() => !alive(dogPid))).toBe(true)
  })
  it('ends without killing anything when the program it watches finishes first', async () => {
    const { app, victim, dog: dogPid } = await startApp()
    process.kill(victim, 'SIGKILL')
    expect(await until(() => !alive(dogPid))).toBe(true)
    expect(alive(app.pid!)).toBe(true) // the app is untouched
  })
  it.each([[[]], [['abc', '5']], [['0', '5']], [['1234', '1']], [['-3', '5']]])('does nothing when given nonsense arguments %j', (args) => {
    const res = spawn(process.execPath, [dog, ...args], { stdio: 'ignore' })
    return new Promise<void>((resolve) => res.once('exit', (code) => { expect(code).toBe(0); resolve() }))
  })
})
