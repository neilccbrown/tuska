import { expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { addProject, ask, newTask } from '../e2e/helpers'
import { npmBinDir, npmGlobalInstall } from '../npmGlobal'
import { prependPath, repoWith, test } from './helpers'

type Api = {
  checkAgent(harness: string): Promise<unknown>
  askAiSearch(req: { query: string; digest: string; harness: string }): Promise<{ answer: string }>
}
const checkAgent = (page: Page, harness: string) => page.evaluate((h) => (window as unknown as { electronAPI: Api }).electronAPI.checkAgent(h), harness)
/** A one-off question, which sends the agent a prompt and reads its answer. */
const search = (page: Page, harness: string) =>
  page.evaluate((h) => (window as unknown as { electronAPI: Api }).electronAPI.askAiSearch({ query: 'walrus', digest: '1.1 a walrus', harness: h }), harness)

// As many people have them: installed with `npm install -g` and found on the PATH, not named by CLAUDE_BIN and the like.
test('agents installed with npm are found on the PATH and run', async ({ world }) => {
  test.setTimeout(240_000)
  const root = path.join(world.scratch, 'npm')
  npmGlobalInstall(root, 'claude', 'fake-claude.mjs', true)
  npmGlobalInstall(root, 'codex', 'fake-codex.mjs')
  npmGlobalInstall(root, 'pi', 'fake-pi.mjs')
  const { page } = await world.launch({}, (env) => {
    delete env.CLAUDE_BIN
    prependPath(env, npmBinDir(path.join(root, 'prefix')))
  })

  for (const harness of ['claude', 'codex', 'pi']) {
    expect(await checkAgent(page, harness), harness).toEqual({ ok: true })
    expect((await search(page, harness)).answer, harness).toContain('walrus') // each fake answers in its own way
  }

  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  await ask(page, 'hello from the path')
})

// The Copilot SDK is a library inside the app's own archive, which runs a script with the app's executable standing in
// for Node. Neither happens when running from source with the tests' other agents.
test('the packaged Copilot SDK loads and can start a Copilot script', async ({ world }) => {
  const marker = path.join(world.scratch, 'copilot-started.json')
  const cli = path.join(world.scratch, 'copilot.js')
  fs.writeFileSync(cli, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ node: process.versions.node }))\nprocess.exit(1)\n`)
  const { page } = await world.launch({ COPILOT_CLI_PATH: cli })

  expect(await checkAgent(page, 'copilot')).toEqual({ ok: false, problem: 'missing' }) // it exits at once
  expect(JSON.parse(fs.readFileSync(marker, 'utf8')).node).toMatch(/^\d+\./)
})
