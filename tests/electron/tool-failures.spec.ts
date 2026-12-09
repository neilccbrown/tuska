import { expect } from '@playwright/test'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { addProject, ask, newTask } from '../e2e/helpers'
import { checkoutPath, expectGone, isAlive, repoWith, test } from './helpers'

// What the app starts on the user's behalf (clones, run commands, the checkout itself) going wrong.

const READY = { timeout: 30_000 }

async function runningProject(world: Parameters<Parameters<typeof test>[2]>[0]['world'], script: string) {
  const launched = await world.launch()
  await addProject(launched.page, repoWith({ 'run.js': script }), undefined, '', undefined, undefined, 'node run.js')
  await newTask(launched.page)
  await checkoutPath(launched.page)
  return launched
}

test('adding a project from a repository that is not there says so and leaves the app usable', async ({ world }) => {
  const { page } = await world.launch()
  const missing = pathToFileURL(path.join(world.scratch, 'no such repo')).href
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill(missing)
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog.getByRole('button', { name: 'Next >' })).toHaveCount(0)
  await expect(dialog).toContainText(/not a git repository|does not exist|not found|could not|failed|error/i, READY)
  // Still usable: fix the address and carry on.
  await dialog.getByLabel('Origin repository URL').fill(repoWith({ 'README.md': 'hello\n' }))
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog.getByRole('button', { name: 'Next >' })).toBeVisible(READY)
})

test('a run command that fails at once is shown as failed, with its output, and can be run again', async ({ world }) => {
  test.setTimeout(120_000)
  const { page } = await runningProject(world, "console.log('about to fail'); console.error('and this is stderr'); process.exit(7)")
  await page.getByTestId('run-button').click()
  await expect(page.getByTestId('run-status')).toHaveClass(/failed/, READY)
  await expect(page.getByTestId('run-log')).toContainText('about to fail')
  await expect(page.getByTestId('run-log')).toContainText('and this is stderr')
  await expect(page.getByTestId('run-button')).toBeVisible() // can go again
})

test('a command that is not there is a failed run, not a hung one', async ({ world }) => {
  test.setTimeout(120_000)
  const launched = await world.launch()
  await addProject(launched.page, repoWith({ 'README.md': 'x\n' }), undefined, '', undefined, undefined, 'definitely-not-a-real-command-xyz')
  await newTask(launched.page)
  await checkoutPath(launched.page)
  await launched.page.getByTestId('run-button').click()
  await expect(launched.page.getByTestId('run-status')).toHaveClass(/failed/, READY)
})

test('a run command with binary output and one enormous line does not break the log or the app', async ({ world }) => {
  test.setTimeout(120_000)
  const { page } = await runningProject(world, "process.stdout.write(Buffer.from([0,1,2,255,254,10])); process.stdout.write('x'.repeat(5_000_000) + '\\n'); console.log('the end')")
  await page.getByTestId('run-button').click()
  await expect(page.getByTestId('run-status')).not.toHaveClass(/running/, READY)
  await expect(page.getByTestId('run-log')).toContainText('the end')
  await ask(page, 'still responsive')
})

test('a run command that ignores the request to stop is still stopped', async ({ world }) => {
  test.skip(process.platform === 'win32', 'Windows ends the whole tree at once')
  test.setTimeout(120_000)
  const { page } = await runningProject(world, "process.on('SIGTERM', () => {}); process.on('SIGINT', () => {}); console.log('pid ' + process.pid); setInterval(() => {}, 1000)")
  await page.getByTestId('run-button').click()
  const log = page.getByTestId('run-log')
  await expect(log).toContainText(/pid \d+/, READY)
  const pid = Number(/pid (\d+)/.exec((await log.textContent())!)![1])
  await page.getByTestId('run-stop').click()
  try { await expectGone(pid) } finally { if (isAlive(pid)) process.kill(pid, 'SIGKILL') }
})

test('a dev server that dies as it starts is shown as failed', async ({ world }) => {
  test.setTimeout(240_000)
  const launched = await world.launch()
  const repo = repoWith({
    'package.json': JSON.stringify({ name: 'webapp', version: '1.0.0', private: true, devDependencies: { vite: 'file:./fake-vite' }, scripts: { dev: 'vite' } }),
    'fake-vite/package.json': JSON.stringify({ name: 'vite', version: '1.0.0', bin: { vite: 'bin/vite.js' } }),
    'fake-vite/bin/vite.js': "#!/usr/bin/env node\nconsole.error('Error: port in use, cannot start'); process.exit(1)\n",
  }, (dir) => {
    fs.chmodSync(path.join(dir, 'fake-vite/bin/vite.js'), 0o755)
    execSync('npm install --package-lock-only --offline --no-audit --no-fund --ignore-scripts', { cwd: dir, stdio: 'pipe' })
  })
  await addProject(launched.page, repo, undefined, 'npm run dev')
  await newTask(launched.page)
  await expect(launched.page.getByTestId('dev-status')).toHaveText(/failed/i, { timeout: 90_000 })
})

test('a checkout deleted by hand does not crash the app, and the failure is explained when the task is used', async ({ world }) => {
  test.setTimeout(180_000)
  const { app, page } = await world.launch()
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  await ask(page, 'first')
  const checkout = await checkoutPath(page)
  // Windows keeps a folder locked for a moment after the program that used it has finished.
  fs.rmSync(checkout, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  await ask(page, 'second', false)
  // Whatever the wording, the user must be told something went wrong, and the window must still be there.
  await expect(page.locator('.item.error, .item').filter({ hasText: /no such file|ENOENT|not found|does not exist|missing|exited unexpectedly|failed/i }).last()).toBeVisible(READY)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
})

test('a configured terminal that does not exist does not take the app down', async ({ world }) => {
  // Never the Open terminal button itself: with no terminal configured that opens a real one on the developer's machine.
  const { app, page } = await world.launch()
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  const cwd = await checkoutPath(page)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const open = (command: string) => page.evaluate(({ cwd, command }) =>
    (window as unknown as { electronAPI: { openTerminal(d: string, c: string): Promise<unknown> } }).electronAPI.openTerminal(cwd, command).then(() => 'ok', (e: Error) => `rejected: ${e.message}`), { cwd, command })
  // The shell starts and then fails to find the program; or the start itself is refused. Either is an answer, neither a crash.
  expect(await open('definitely-not-a-terminal-xyz {path}')).toMatch(/^(ok|rejected: .+)$/)
  expect(errors).toEqual([])
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
})
