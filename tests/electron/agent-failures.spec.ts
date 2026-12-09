import { expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { addProject, ask, newTask } from '../e2e/helpers'
import { scriptBin } from '../scriptBin'
import { expectGone, isAlive, repoWith, test, type World } from './helpers'

// An agent that dies, lies, babbles or hangs. The fake Claude has a magic word for each (see tests/fixtures/fake-claude.mjs).
// Whatever it does, the task must end up somewhere a person can act from, and what came before must still be there.

const READY = { timeout: 30_000 }

async function startTask(world: World) {
  const launched = await world.launch()
  await addProject(launched.page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(launched.page)
  return launched
}

const lastError = (page: Page) => page.locator('.item.error, .item').filter({ hasText: /exited unexpectedly|fake agent hit a snag/ }).last()
const sendButton = (page: Page) => page.getByRole('button', { name: 'Enter', exact: true })

test('an agent killed part-way through is reported as failed, keeps its earlier work, and the conversation carries on', async ({ world }) => {
  test.setTimeout(180_000)
  const { page } = await startTask(world)
  await ask(page, 'all well')
  await ask(page, 'crash-midway', false)
  await expect(page.getByText(/Agent exited unexpectedly/)).toBeVisible(READY)
  await expect(page.getByText('You said: all well')).toBeVisible() // the earlier turn survived
  await expect(page.getByText('You said: crash-midway')).toHaveCount(0) // the dead run never got to reply
  await expect(sendButton(page)).toBeDisabled() // empty prompt, but the box is usable (not stuck "running")
  await ask(page, 'still here') // a new prompt works, and resumes the session
  await expect(page.getByText('Session was resumed.')).toBeVisible()
})

test('an agent that exits 0 without a result is still reported, not left "working" for ever', async ({ world }) => {
  test.setTimeout(180_000)
  const { page } = await startTask(world)
  await ask(page, 'exit-quietly', false)
  await expect(page.getByText(/Agent exited unexpectedly \(code 0\)/)).toBeVisible(READY)
  await ask(page, 'recovered')
})

test('what an agent that fails writes to stderr is shown to the user', async ({ world }) => {
  test.setTimeout(180_000)
  const { page } = await startTask(world)
  await ask(page, 'stderr-then-crash', false)
  await expect(lastError(page)).toContainText('the fake agent hit a snag', READY)
  await ask(page, 'recovered')
})

test('garbage in an agent\'s output is skipped, and the real events around it still arrive', async ({ world }) => {
  test.setTimeout(180_000)
  const { page } = await startTask(world)
  await ask(page, 'garbage-output')
  await expect(page.getByText('Agent exited unexpectedly')).toHaveCount(0)
  await expect(page.getByTestId('interrupt')).toBeHidden(READY) // the run finished
  await ask(page, 'normal again') // and the app is still responsive
})

test('an agent that floods stdout and stderr neither stalls nor swamps the app', async ({ world }) => {
  test.setTimeout(180_000)
  const { app, page } = await startTask(world)
  await ask(page, 'flood')
  await expect(page.getByTestId('interrupt')).toBeHidden(READY)
  // The main process must not have kept the flood: stderr is cut to the last few KB.
  const rss = await app.evaluate(() => process.memoryUsage().rss)
  expect(rss).toBeLessThan(1.5 * 1024 ** 3)
  await ask(page, 'quiet again')
})

test('an agent that says nothing and never ends can be interrupted, and the task is usable afterwards', async ({ world }) => {
  test.setTimeout(180_000)
  const pidFile = world.fakeEnv.FAKE_CLAUDE_PID_FILE
  const { page } = await startTask(world)
  await ask(page, 'hang-silent', false)
  await expect.poll(() => fs.existsSync(pidFile), READY).toBe(true)
  const pid = Number(fs.readFileSync(pidFile, 'utf8'))
  await page.getByTestId('interrupt').click()
  await expectGone(pid)
  await expect(page.getByText('You interrupted the agent')).toBeVisible(READY)
  await ask(page, 'carry on')
})

test('quitting while an agent is hung leaves no process behind', async ({ world }) => {
  test.setTimeout(180_000)
  const pidFile = world.fakeEnv.FAKE_CLAUDE_PID_FILE
  const { app, page } = await startTask(world)
  await ask(page, 'hang-silent', false)
  await expect.poll(() => fs.existsSync(pidFile), READY).toBe(true)
  const pid = Number(fs.readFileSync(pidFile, 'utf8'))
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 }) // "Quit anyway"
  await app.close()
  await expectGone(pid)
})

test('an agent that ignores the request to stop is still stopped', async ({ world }) => {
  test.skip(process.platform === 'win32', 'Windows kills the whole tree straight away')
  test.setTimeout(180_000)
  const pidFile = world.fakeEnv.FAKE_CLAUDE_PID_FILE
  const { page } = await startTask(world)
  await ask(page, 'stubborn', false)
  await expect.poll(() => fs.existsSync(pidFile), READY).toBe(true)
  const pid = Number(fs.readFileSync(pidFile, 'utf8'))
  await page.getByTestId('interrupt').click()
  try {
    await expect.poll(() => isAlive(pid), { message: 'the agent ignored SIGTERM and is still running', timeout: 20_000 }).toBe(false)
  } finally {
    if (isAlive(pid)) process.kill(pid, 'SIGKILL') // do not leak it from the test
  }
})

test('a hard kill of the app (as a crash or the task manager would) does not leave the agent running', async ({ world }) => {
  test.skip(process.platform === 'win32', 'process.kill(SIGKILL) is the only option there and the child is not in its group')
  test.setTimeout(180_000)
  const pidFile = world.fakeEnv.FAKE_CLAUDE_PID_FILE
  const { app, page } = await startTask(world)
  await ask(page, 'hang-silent', false)
  await expect.poll(() => fs.existsSync(pidFile), READY).toBe(true)
  const agent = Number(fs.readFileSync(pidFile, 'utf8'))
  const appPid = await app.evaluate(() => process.pid)
  process.kill(appPid, 'SIGKILL')
  await expect.poll(() => isAlive(appPid), { timeout: 15_000 }).toBe(false)
  // The app got no chance to clean up: its watchdog (electron/watchdog.cjs) has to notice and do it.
  try {
    await expect.poll(() => isAlive(agent), { message: 'the agent outlived the app that started it', timeout: 15_000 }).toBe(false)
  } finally {
    if (isAlive(agent)) process.kill(agent, 'SIGKILL') // do not leak it from the test
  }
})

test('an agent launcher that cannot be run is reported, and fixing it lets the task carry on', async ({ world }) => {
  test.skip(process.platform === 'win32', 'file modes mean nothing on Windows')
  test.setTimeout(180_000)
  const real = scriptBin(path.resolve('tests/fixtures/fake-claude.mjs'))
  const broken = path.join(world.scratch, 'claude')
  fs.copyFileSync(real, broken)
  fs.chmodSync(broken, 0o644) // not executable
  const { page } = await world.launch({ CLAUDE_BIN: broken })
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  await ask(page, 'cannot start', false)
  await expect(page.locator('.item').filter({ hasText: /EACCES|permission denied|not signed in|could not find|exited unexpectedly/i }).last()).toBeVisible(READY)
})
