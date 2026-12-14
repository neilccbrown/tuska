import { expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { addProject, ask, newTask } from '../e2e/helpers'
import { npmBinDir, npmGlobalInstall } from '../npmGlobal'
import { checkoutPath, expectGone, lockfile, repoWith, test, useAgentForProject } from './helpers'

// The programs the app starts are where Windows, Linux and a packaged build differ most: npm is a .cmd file on Windows,
// stopping a process tree works differently on each, and the port guard has to be read from outside the app's archive.

/** Stands in for Vite: serves its own process id on whichever port it is told. */
const FAKE_VITE = `#!/usr/bin/env node
const http = require('node:http')
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
http.createServer((q, s) => s.end(String(process.pid))).listen(port, '127.0.0.1', () => console.log('listening on ' + port))
`

const webRepo = () => repoWith({
  'package.json': JSON.stringify({ name: 'webapp', version: '1.0.0', private: true, devDependencies: { vite: 'file:./fake-vite' }, scripts: { dev: 'vite --port 8081' } }),
  'fake-vite/package.json': JSON.stringify({ name: 'vite', version: '1.0.0', bin: { vite: 'bin/vite.js' } }),
  'fake-vite/bin/vite.js': FAKE_VITE,
}, (dir) => {
  fs.chmodSync(path.join(dir, 'fake-vite/bin/vite.js'), 0o755)
  lockfile(dir)
})

/** The process id the dev server on `port` answers with, or 0 if nothing answers. */
const serving = (port: number) => fetch(`http://127.0.0.1:${port}/`).then(async (r) => Number(await r.text()), () => 0)
const waitForServer = async (port: number) => {
  await expect.poll(() => serving(port), { timeout: 30_000 }).toBeGreaterThan(0)
  return serving(port)
}

test('a web task installs, runs its dev server on its own port despite a hard-coded one, and stops it on request and on quit', async ({ world }) => {
  test.setTimeout(240_000)
  const { app, page } = await world.launch()
  await addProject(page, webRepo(), undefined, 'npm run dev')
  await newTask(page)
  const checkout = await checkoutPath(page)
  expect(fs.existsSync(path.join(checkout, 'node_modules', 'vite', 'package.json'))).toBe(true)
  const port = Number((await page.locator('.meta .port').textContent())!.replace(':', ''))
  expect(port).not.toBe(8081)

  await expect(page.getByTestId('dev-status')).toHaveText('running', { timeout: 60_000 })
  const first = await waitForServer(port)

  // The agent is given the same port, and the guard that moves its dev servers there.
  await ask(page, 'which port', false)
  await expect(page.getByText(`PORT=${port} TUSKA_PORT=${port} guard=loaded`)).toBeVisible({ timeout: 30_000 })

  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.getByTestId('dev-status')).toHaveText('stopped')
  await expectGone(first)
  expect(await serving(port)).toBe(0)

  await page.getByRole('button', { name: 'Start', exact: true }).click()
  const second = await waitForServer(port)
  await app.close()
  await expectGone(second)
})

/** A program that starts another, prints both ids and never ends by itself. */
const ENDLESS = `
const { spawn } = require('node:child_process')
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' })
console.log('pids ' + process.pid + ' ' + child.pid)
setInterval(() => {}, 1000)
`

test('a run command shows its output, and Stop and quitting end everything it started', async ({ world }) => {
  test.setTimeout(180_000)
  const { app, page } = await world.launch()
  await addProject(page, repoWith({ 'endless.js': ENDLESS }), undefined, '', undefined, undefined, 'node endless.js')
  await newTask(page)
  await checkoutPath(page)

  const log = page.getByTestId('run-log')
  const startedPids = async () => {
    await expect(log).toContainText(/pids \d+ \d+/, { timeout: 30_000 })
    return /pids (\d+) (\d+)/.exec((await log.textContent())!)!.slice(1).map(Number)
  }
  await page.getByTestId('run-button').click()
  const first = await startedPids()
  await page.getByTestId('run-stop').click()
  for (const pid of first) await expectGone(pid)

  await page.getByTestId('run-button').click()
  await expect(log).not.toContainText(`pids ${first[0]} `)
  const second = await startedPids()
  await app.close()
  for (const pid of second) await expectGone(pid)
})

// Windows does not stop what a program started when the program is killed, so the app has to.
for (const agent of ['claude', 'codex']) {
  test(`interrupting ${agent}, and quitting, also stop the command it is running`, async ({ world }) => {
    test.setTimeout(240_000)
    // Installed as with npm, so that the app starts Node itself. The tests' usual launcher on Windows would stop
    // everything under it of its own accord.
    const root = path.join(world.scratch, 'npm')
    npmGlobalInstall(root, agent, `fake-${agent}.mjs`)
    const bin = path.join(npmBinDir(path.join(root, 'prefix')), process.platform === 'win32' ? `${agent}.cmd` : agent)
    const pidFile = path.join(world.scratch, 'command.pid')
    const { app, page } = await world.launch({ [`${agent.toUpperCase()}_BIN`]: bin, FAKE_CLAUDE_COMMAND_PID_FILE: pidFile, CODEX_FAKE_COMMAND_PID_FILE: pidFile })
    await addProject(page, repoWith({ 'README.md': 'hello\n' }))
    if (agent !== 'claude') await useAgentForProject(page, agent)
    await newTask(page)

    const commandStarted = async () => {
      await expect.poll(() => (fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0), { timeout: 30_000 }).toBeGreaterThan(0)
      const pid = Number(fs.readFileSync(pidFile, 'utf8'))
      fs.rmSync(pidFile)
      return pid
    }
    await ask(page, 'run-command', false)
    const first = await commandStarted()
    await page.getByTestId('interrupt').click()
    await expectGone(first)

    await ask(page, 'run-command again', false)
    const second = await commandStarted()
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 }) // "Quit anyway"
    await app.close()
    await expectGone(second)
  })
}

// The Copilot SDK runs the CLI's script itself, so there is nothing to install. A runtime that answers no request to stop
// is the case where Interrupt used to do nothing at all: no note, and the command still running.
for (const deaf of [false, true]) {
  test(`interrupting copilot${deaf ? '' : ', and quitting,'} stops the command it is running${deaf ? ', even if its runtime does not answer' : ''}`, async ({ world }) => {
    test.setTimeout(240_000)
    // Asked to stop, a real runtime stops its own commands. Windows cannot rely on that, so there the command must go
    // although the runtime never tries: the app has to find it.
    const pidFile = path.join(world.scratch, 'command.pid')
    const { app, page } = await world.launch({ COPILOT_CLI_PATH: path.resolve('tests/fixtures/fake-copilot.js'), COPILOT_FAKE_COMMAND_PID_FILE: pidFile, ...(deaf ? { COPILOT_FAKE_DEAF: '1' } : {}) })
    await addProject(page, repoWith({ 'README.md': 'hello\n' }))
    await useAgentForProject(page, 'copilot')
    await newTask(page)

    const commandStarted = async () => {
      await expect.poll(() => (fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0), { timeout: 30_000 }).toBeGreaterThan(0)
      const pid = Number(fs.readFileSync(pidFile, 'utf8'))
      fs.rmSync(pidFile)
      return pid
    }
    await ask(page, 'run-command', false)
    const command = await commandStarted()
    await page.getByTestId('interrupt').click()
    await expect(page.getByText('You interrupted the agent.')).toBeVisible({ timeout: 30_000 })
    await expectGone(command)
    await expect(page.getByTestId('interrupt')).toHaveCount(0)

    // The task is free for the next prompt.
    await ask(page, 'carry on', false)
    await expect(page.getByText('Copilot was asked for model default at effort default.')).toBeVisible({ timeout: 30_000 })
    if (deaf) return // quitting does not wait for a runtime that will not answer, so only Windows could stop this one's command

    await ask(page, 'run-command again', false)
    const second = await commandStarted()
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 }) // "Quit anyway"
    await app.close()
    await expectGone(second)
  })
}
