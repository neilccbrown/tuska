import { expect, test, type Page } from '@playwright/test'
import { addProject, freshApp, newTask, openProjectSettings } from './helpers'

// The buttons would open real windows on the machine running the tests, so the backend calls are intercepted.
type Req = { url: string; body: any }
async function interceptTools(page: Page, reply: { status: number; json?: unknown } = { status: 204 }) {
  const seen: Req[] = []
  await page.route(/\/api\/open-(folder|terminal)$/, (route) => {
    seen.push({ url: new URL(route.request().url()).pathname, body: route.request().postDataJSON() })
    return route.fulfill(reply)
  })
  return seen
}

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

async function setGlobalTerminal(page: Page, command: string) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Tools' }).click()
  await dialog.getByLabel(/Terminal command/).first().fill(command)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
}

test('View folder asks the host to show the task checkout, and Copy path shows the same folder', async ({ page }) => {
  const seen = await interceptTools(page)
  await page.getByTestId('view-folder').click()
  await expect.poll(() => seen.length).toBe(1)
  expect(seen[0].url).toBe('/api/open-folder')
  expect(seen[0].body.cwd).toBe(await page.getByTestId('copy-path').getAttribute('title'))
  await expect(page.getByTestId('tool-error')).toHaveCount(0)
})

test('Open terminal sends no command when none is configured', async ({ page }) => {
  const seen = await interceptTools(page)
  await page.getByTestId('open-terminal').click()
  await expect.poll(() => seen.length).toBe(1)
  expect(seen[0].url).toBe('/api/open-terminal')
  expect(seen[0].body.cwd).toBe(await page.getByTestId('copy-path').getAttribute('title'))
  expect((seen[0].body.command ?? '')).toBe('')
})

test('Open terminal uses the command from the Tools setting', async ({ page }) => {
  await setGlobalTerminal(page, 'open -a iTerm {path}')
  const seen = await interceptTools(page)
  await page.getByTestId('open-terminal').click()
  await expect.poll(() => seen.length).toBe(1)
  expect(seen[0].body.command).toBe('open -a iTerm {path}')
})

test('a blank-looking terminal command (only spaces) counts as not configured', async ({ page }) => {
  await setGlobalTerminal(page, '   ')
  const seen = await interceptTools(page)
  await page.getByTestId('open-terminal').click()
  await expect.poll(() => seen.length).toBe(1)
  expect((seen[0].body.command ?? '')).toBe('')
})

test('a per-project terminal command overrides the global one', async ({ page }) => {
  await setGlobalTerminal(page, 'global-term {path}')
  const dialog = await openProjectSettings(page)
  await dialog.getByRole('tab', { name: 'Tools' }).click()
  await expect(dialog.getByLabel(/Terminal command for this project/)).toBeDisabled()
  await dialog.getByRole('checkbox', { name: /Override Terminal command/ }).check()
  await dialog.getByLabel(/Terminal command for this project/).fill('project-term {path}')
  await dialog.getByRole('button', { name: 'Close' }).click()
  const seen = await interceptTools(page)
  await page.getByTestId('open-terminal').click()
  await expect.poll(() => seen.length).toBe(1)
  expect(seen[0].body.command).toBe('project-term {path}')
})

test('the project dialog cannot edit the all-projects terminal command, only override it', async ({ page }) => {
  await setGlobalTerminal(page, 'global-term {path}')
  const dialog = await openProjectSettings(page)
  await dialog.getByRole('tab', { name: 'Tools' }).click()
  await expect(dialog.getByLabel(/all projects/i)).toHaveCount(0)
  const field = dialog.getByLabel(/Terminal command for this project/)
  const override = dialog.getByRole('checkbox', { name: /Override Terminal command/ })
  await expect(override).not.toBeChecked()
  await expect(field).toBeDisabled()
  await expect(field).toHaveAttribute('placeholder', 'global-term {path}')
  await override.check()
  await expect(field).toBeEnabled()
  await override.uncheck()
  await expect(field).toBeDisabled()
})

test('shows the error when the terminal cannot be opened, and clears it again', async ({ page }) => {
  await interceptTools(page, { status: 500, json: { error: 'No terminal found. Set one under Settings > Tools.' } })
  await page.getByTestId('open-terminal').click()
  await expect(page.getByTestId('tool-error')).toContainText('No terminal found')
  await expect(page.getByTestId('tool-error')).toHaveCount(0, { timeout: 10000 })
})

test('shows the error when the folder cannot be opened', async ({ page }) => {
  await interceptTools(page, { status: 500, json: { error: 'spawn xdg-open ENOENT' } })
  await page.getByTestId('view-folder').click()
  await expect(page.getByTestId('tool-error')).toContainText('xdg-open')
})

test('the host refuses a folder that is not one of its checkouts', async ({ request }) => {
  for (const path of ['/api/open-folder', '/api/open-terminal']) {
    const res = await request.post(path, { headers: { 'x-tuska': '1' }, data: JSON.stringify({ cwd: '/etc' }) })
    expect(res.ok()).toBe(false)
  }
})

test('"Speed up npm installation" is on for all projects, and a project can override it', async ({ page }) => {
  const dialog = await openProjectSettings(page)
  await dialog.getByRole('tab', { name: 'Tools' }).click()
  const override = dialog.getByRole('checkbox', { name: 'Override Speed up npm installation in this project' })
  const value = dialog.getByRole('checkbox', { name: 'Speed up npm installation for this project' })
  await expect(override).not.toBeChecked()
  await expect(value).toBeDisabled()
  await expect(value).toBeChecked() // follows the central setting, which is on by default
  await override.check()
  await expect(value).toBeEnabled()
  await value.uncheck()
  await override.uncheck()
  await expect(value).toBeDisabled()
  await expect(value).toBeChecked() // back to following the central setting
})
