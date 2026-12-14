import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileUrl, FIXTURES } from './env'
import { addProject, chooseFreeText, clickNewTaskOn, freshApp } from './helpers'

const REPO = path.join(FIXTURES, 'lfs-repo')
const OBJECTS = path.join(REPO, '.git', 'lfs', 'objects')
// New for each test: the project's copy of the history outlives a test, along with any large files cached in it.
let content: string

const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: REPO, encoding: 'utf8', stdio: 'pipe' })
const hasLfs = (() => {
  try {
    execFileSync('git', ['lfs', 'version'], { stdio: 'pipe' })
    return !!execFileSync('git', ['config', '--get', 'filter.lfs.process'], { encoding: 'utf8' }).trim()
  } catch { return false }
})()

test.skip(!hasLfs, 'needs git-lfs set up')

test.beforeEach(async ({ page, request }) => {
  fs.rmSync(REPO, { recursive: true, force: true })
  fs.mkdirSync(REPO, { recursive: true })
  git('init', '-q')
  git('lfs', 'install', '--local')
  git('lfs', 'track', '*.bin')
  content = `the real contents of a large file ${Date.now()}\n`
  fs.writeFileSync(path.join(REPO, 'big.bin'), content)
  git('add', '-A')
  git('commit', '-qm', 'init')
  await freshApp(page, request)
})

/** A task in a project whose LFS files the server has lost, so its checkout fails. */
async function failedTask(page: Page) {
  await addProject(page, fileUrl(REPO))
  fs.renameSync(OBJECTS, `${OBJECTS}.gone`)
  await clickNewTaskOn(page.locator('.project-row').first())
  await chooseFreeText(page)
  await expect(page.getByTestId('lfs-hint')).toBeVisible({ timeout: 30000 })
  await expect(page.locator('.msg.error')).toContainText('smudge filter lfs failed')
}
const bigFile = async (page: Page) => fs.readFileSync(path.join((await page.getByTestId('copy-path').getAttribute('title', { timeout: 30000 }))!.trim(), 'big.bin'), 'utf8')

test('a failed Git LFS download can be retried once fixed', async ({ page }) => {
  await failedTask(page)
  fs.renameSync(`${OBJECTS}.gone`, OBJECTS)
  await page.getByTestId('retry-clone').click()
  expect(await bigFile(page)).toBe(content)
})

test('a task can be set up without the large files', async ({ page }) => {
  await failedTask(page)
  await page.getByTestId('retry-clone-no-lfs').click()
  expect(await bigFile(page)).toContain('version https://git-lfs')
})
