import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { addProject, API, ask, freshApp, newTask } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

async function checkoutPath(request: APIRequestContext): Promise<string> {
  let path = ''
  await expect.poll(async () => {
    const state = JSON.parse(await (await request.get('/api/state', { headers: API })).text())
    path = state.projects[0]?.tasks[0]?.checkout?.path ?? ''
    return path
  }, { timeout: 30000 }).not.toBe('')
  return path
}

const sh = (cwd: string, cmd: string) => execSync(cmd, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
const dialog = (page: Page) => page.getByTestId('diff-dialog')
const fileSection = (page: Page, name: string) => dialog(page).getByTestId('diff-file').filter({ has: page.getByRole('heading', { name, exact: false }) })
const openDiff = async (page: Page) => { await page.getByTestId('diffstat').click(); await expect(dialog(page)).toBeVisible() }

test('clicking the header diffstat shows the new file the +N comes from', async ({ page }) => {
  await ask(page, 'make it dirty')
  await expect(page.getByTestId('diffstat')).toContainText('+1 -0')
  await openDiff(page)
  await expect(dialog(page).getByRole('heading', { name: 'Changed files' })).toBeVisible()
  const file = fileSection(page, 'dirty.txt')
  await expect(file).toHaveCount(1)
  await expect(file.locator('.cm-content')).toContainText('uncommitted')
  await expect(file.locator('.cm-changedLine')).toHaveCount(1)
})

test('the diffstat is a button that opens the diff from the keyboard too', async ({ page }) => {
  await ask(page, 'make it dirty')
  const stat = page.getByTestId('diffstat')
  await expect(stat).toHaveJSProperty('tagName', 'BUTTON')
  await stat.focus()
  await page.keyboard.press('Enter')
  await expect(dialog(page)).toBeVisible()
})

test('a changed tracked file shows its removed and added lines', async ({ page, request }) => {
  const dir = await checkoutPath(request)
  fs.writeFileSync(`${dir}/README.md`, 'goodbye\n') // replaces "hello"
  await ask(page, 'make it dirty')
  await expect(page.getByTestId('diffstat')).toContainText('+2 -1')
  await openDiff(page)
  const readme = fileSection(page, 'README.md')
  await expect(readme.locator('.cm-deletedChunk')).toContainText('hello')
  await expect(readme.locator('.cm-changedLine')).toContainText('goodbye')
  await expect(dialog(page).getByTestId('diff-file')).toHaveCount(2) // README.md and dirty.txt, the same files as the counts
})

test('the counts and the dialog agree: both leave out untracked files', async ({ page, request }) => {
  const dir = await checkoutPath(request)
  fs.writeFileSync(`${dir}/untracked.txt`, 'a\nb\nc\n')
  await ask(page, 'make it dirty')
  await expect(page.getByTestId('diffstat')).toContainText('+1 -0')
  await openDiff(page)
  await expect(dialog(page).getByTestId('diff-file')).toHaveCount(1)
  await expect(fileSection(page, 'untracked.txt')).toHaveCount(0)
})

test('committed but unpushed work is part of the diff', async ({ page }) => {
  await ask(page, 'just commit it')
  await expect(page.getByTestId('diffstat')).toContainText('+1 -0')
  await openDiff(page)
  await expect(fileSection(page, 'change-')).toHaveCount(1)
})

test('with nothing changed, the dialog says so', async ({ page }) => {
  await ask(page, 'look around')
  await expect(page.getByTestId('diffstat')).toContainText('+0 -0')
  await openDiff(page)
  await expect(dialog(page).getByText('No changes')).toBeVisible()
  await expect(dialog(page).getByTestId('diff-file')).toHaveCount(0)
})

test('a binary file is listed but not shown', async ({ page, request }) => {
  const dir = await checkoutPath(request)
  fs.writeFileSync(`${dir}/pic.bin`, Buffer.from([0, 1, 2, 0, 255, 0]))
  sh(dir, 'git add pic.bin')
  await ask(page, 'make it dirty')
  await openDiff(page)
  await expect(fileSection(page, 'pic.bin')).toContainText('Binary file, not shown')
  await expect(fileSection(page, 'pic.bin').locator('.cm-content')).toHaveCount(0)
  await expect(fileSection(page, 'dirty.txt').locator('.cm-content')).toBeVisible() // the others still render
})

test('a deleted file shows what was removed', async ({ page, request }) => {
  const dir = await checkoutPath(request)
  fs.rmSync(`${dir}/README.md`)
  await ask(page, 'make it dirty')
  await expect(page.getByTestId('diffstat')).toContainText('-1')
  await openDiff(page)
  await expect(fileSection(page, 'README.md').locator('.cm-deletedChunk')).toContainText('hello')
})

test('a renamed file shows where it came from', async ({ page, request }) => {
  const dir = await checkoutPath(request)
  sh(dir, 'git mv README.md GUIDE.md')
  await ask(page, 'make it dirty')
  await openDiff(page)
  await expect(fileSection(page, 'GUIDE.md')).toContainText('Renamed from README.md')
})

test('Close, Escape and a click outside all close the dialog, and it reloads fresh each time', async ({ page, request }) => {
  const dir = await checkoutPath(request)
  await ask(page, 'make it dirty')
  await openDiff(page)
  await expect(fileSection(page, 'dirty.txt').locator('.cm-content')).toContainText('uncommitted')

  await dialog(page).getByRole('button', { name: 'Close' }).click()
  await expect(dialog(page)).toBeHidden()

  fs.writeFileSync(`${dir}/dirty.txt`, 'changed since\n')
  await openDiff(page)
  await expect(fileSection(page, 'dirty.txt').locator('.cm-content')).toContainText('changed since')
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeHidden()

  await openDiff(page)
  await page.mouse.click(2, 2) // the backdrop
  await expect(dialog(page)).toBeHidden()
})

test('the dialog is read-only', async ({ page }) => {
  await ask(page, 'make it dirty')
  await openDiff(page)
  await expect(fileSection(page, 'dirty.txt').locator('.cm-content')).toHaveAttribute('contenteditable', 'false')
})
