import { expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { addProject, ask, newTask, taskRow } from '../e2e/helpers'
import { checkoutPath, prependPath, repoWith, test, type World } from './helpers'

// Paths: every folder here has a space and a non-ASCII letter in its name (see `tempDir`), and Windows separates with "\".

/** Calls a preload function, as the interface would. */
const api = <T>(page: Page, name: string, ...args: unknown[]) =>
  page.evaluate(({ name, args }) => (window as unknown as { electronAPI: Record<string, (...a: unknown[]) => Promise<unknown>> }).electronAPI[name](...args), { name, args }) as Promise<T>

async function taskIn(world: World, edit?: (env: Record<string, string>) => void) {
  const { app, page } = await world.launch({}, edit)
  await addProject(page, repoWith({ 'README.md': 'hello\n', 'src/deep/needle.txt': 'a needle here\n' }))
  await newTask(page)
  return { app, page, cwd: await checkoutPath(page) }
}

test('files in a checkout can be listed, searched, read and saved, but nothing outside it', async ({ world }) => {
  test.setTimeout(180_000)
  const { page, cwd } = await taskIn(world)
  expect(cwd.startsWith(path.join(world.userData, 'checkouts'))).toBe(true)

  expect(await api(page, 'listCheckoutFiles', cwd)).toEqual(['README.md', 'src/deep/needle.txt'])
  expect(await api(page, 'searchCheckoutContent', { cwd, query: 'needle', matchCase: false })).toMatchObject({ matches: [{ path: 'src/deep/needle.txt', line: 1 }] })
  const history = await api<{ commits: unknown[] }>(page, 'getHistory', { cwd })
  expect(history.commits).toHaveLength(1)

  const read = await api<{ kind: string; text: string; version: string }>(page, 'readCheckoutFile', { cwd, path: 'src/deep/needle.txt' })
  expect(read.kind).toBe('text')
  const saved = await api(page, 'writeCheckoutFile', { cwd, path: 'src/deep/needle.txt', text: 'thread\r\nfil é\n', baseVersion: read.version })
  expect(saved).toMatchObject({ ok: true })
  expect(fs.readFileSync(path.join(cwd, 'src', 'deep', 'needle.txt'), 'utf8')).toBe('thread\r\nfil é\n') // line endings kept
  // The file has changed since `read`, so saving over it again is refused.
  expect(await api(page, 'writeCheckoutFile', { cwd, path: 'src/deep/needle.txt', text: 'x', baseVersion: read.version })).toEqual({ ok: false, conflict: true })

  fs.writeFileSync(path.join(world.userData, 'secret.txt'), 'secret')
  for (const outside of ['../../../secret.txt', '..\\..\\..\\secret.txt', path.join(world.userData, 'secret.txt'), '.git/config']) {
    await expect(api(page, 'readCheckoutFile', { cwd, path: outside }), outside).rejects.toThrow(/Invalid file path/)
  }
  await expect(api(page, 'listCheckoutFiles', world.userData)).rejects.toThrow(/Checkout not found/)
})

// Git makes its object files read-only, which on Windows stops a plain delete.
test('archiving a clean task deletes its working copy, including the commits made there', async ({ world }) => {
  test.setTimeout(180_000)
  const { page, cwd } = await taskIn(world)
  // If the delete fails the app keeps the copy and only logs why, so listen for that.
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await ask(page, 'push') // commits a file and pushes it, so there are git objects of the checkout's own
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await expect.poll(() => (fs.existsSync(cwd) ? `still there. ${errors.join('\n')}` : 'deleted'), { timeout: 30_000 }).toBe('deleted')
})

test('a configured terminal command runs in the checkout, with {path} quoted for the system’s shell', async ({ world }) => {
  test.setTimeout(180_000)
  const { page, cwd } = await taskIn(world)
  const script = path.join(world.scratch, 'terminal.js')
  fs.writeFileSync(script, "require('node:fs').writeFileSync('opened.txt', process.argv[2])\n")
  await api(page, 'openTerminal', cwd, `node "${script}" {path}`)
  const opened = path.join(cwd, 'opened.txt')
  await expect.poll(() => (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8') : ''), { timeout: 15_000 }).toBe(cwd)
})

test('on Linux, View folder uses xdg-open and Open terminal the system terminal', async ({ world }) => {
  test.skip(process.platform !== 'linux', 'Linux only: the file manager and terminal cannot be stood in for elsewhere')
  test.setTimeout(180_000)
  const bin = path.join(world.scratch, 'bin')
  const log = path.join(world.scratch, 'opened.log')
  fs.mkdirSync(bin)
  for (const name of ['xdg-open', 'x-terminal-emulator']) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nprintf '%s|%s|%s\\n' ${name} "$PWD" "$*" >> '${log}'\n`, { mode: 0o755 })
  }
  const { page, cwd } = await taskIn(world, (env) => prependPath(env, bin))
  const opened = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')

  await page.getByTestId('view-folder').click()
  await expect.poll(opened).toContain(`|${cwd}\n`)
  await page.getByTestId('open-terminal').click()
  await expect.poll(opened).toContain(`x-terminal-emulator|${cwd}|\n`)
})

test('a damaged state file is set aside and the app still starts', async ({ world }) => {
  fs.writeFileSync(path.join(world.userData, 'state.json'), '{"projects": [')
  const { page } = await world.launch()
  await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
  const aside = fs.readdirSync(world.userData).filter((f) => f.startsWith('state.json.corrupt-'))
  expect(aside).toHaveLength(1)
  expect(fs.readFileSync(path.join(world.userData, aside[0]), 'utf8')).toBe('{"projects": [')
})
