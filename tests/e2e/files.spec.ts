import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import fs from 'node:fs'
import { addProject, API, chooseFreeText, freshApp, taskRow, clickNewTask } from './helpers'

test.beforeEach(async ({ page, request }) => freshApp(page, request))

async function openFiles(page: import('@playwright/test').Page, name: string) {
  await page.locator('.project-row', { hasText: name }).click({ button: 'right' })
  await page.getByRole('menu').getByText('Files…').click()
}

test('Files… in the project menu replaces the right pane with the files of the (updated) repository', async ({ page }) => {
  await addProject(page)
  await openFiles(page, 'origin')
  const tree = page.getByRole('tree', { name: 'Project files' })
  await expect(tree.getByRole('treeitem', { name: 'README.md' })).toBeVisible({ timeout: 30000 })
  await expect(page.getByText('To get started, add a task to this project')).toHaveCount(0)

  await page.getByRole('button', { name: 'Close file view' }).click()
  await expect(tree).toBeHidden()
  await expect(page.getByText('To get started, add a task to this project')).toBeVisible()
})

test('folders expand and collapse, and selecting a task leaves the file view', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/project-files', (route) => route.fulfill({ json: { files: ['src/app.ts', 'src/ui/view.vue', 'README.md'] } }))
  await openFiles(page, 'origin')
  const tree = page.getByRole('tree', { name: 'Project files' })
  await expect(tree.getByRole('treeitem', { name: 'README.md' })).toBeVisible()
  await expect(tree.getByRole('treeitem', { name: 'app.ts' })).toHaveCount(0)

  await tree.getByRole('treeitem', { name: 'src' }).click()
  await expect(tree.getByRole('treeitem', { name: 'app.ts' })).toBeVisible()
  await expect(tree.getByRole('treeitem', { name: 'view.vue' })).toHaveCount(0)
  await tree.getByRole('treeitem', { name: 'ui' }).click()
  await expect(tree.getByRole('treeitem', { name: 'view.vue' })).toBeVisible()
  await tree.getByRole('treeitem', { name: 'src' }).click()
  await expect(tree.getByRole('treeitem', { name: 'app.ts' })).toHaveCount(0)

  await clickNewTask(page)
  await expect(tree).toBeHidden()
  await expect(taskRow(page, 'Task 1')).toBeVisible()
})

test('shows the error when the repository cannot be updated', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/project-files', (route) => route.fulfill({ status: 500, json: { error: 'no network' } }))
  await openFiles(page, 'origin')
  await expect(page.getByRole('alert')).toContainText('no network')
})

test('searching shows file name matches above content matches, and clicking one reveals it in the tree', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/project-files', (route) => route.fulfill({ json: { files: ['src/deep/Needle.ts', 'src/other.ts', 'README.md'] } }))
  await page.route('**/api/project-search', async (route) => {
    const body = route.request().postDataJSON()
    expect(body.query).toBe('needle')
    await new Promise((r) => setTimeout(r, 600)) // content search is the slow one
    await route.fulfill({ json: { matches: [{ path: 'src/other.ts', line: 7, text: 'const needle = 1' }], truncated: false } })
  })
  await openFiles(page, 'origin')
  const tree = page.getByRole('tree', { name: 'Project files' })
  await expect(tree.getByRole('treeitem', { name: 'README.md' })).toBeVisible()

  await page.getByLabel('Search file names and contents').fill('needle')
  const names = page.getByTestId('name-results')
  const contents = page.getByTestId('content-results')
  await expect(names.getByRole('button', { name: 'src/deep/Needle.ts' })).toBeVisible()
  await expect(names.getByRole('button')).toHaveCount(1)
  await expect(contents.getByRole('status')).toHaveText('Searching…') // names are already there while contents are pending
  await expect(contents.getByText('const needle = 1')).toBeVisible()
  await expect(contents.getByRole('button', { name: 'src/other.ts' })).toBeVisible()

  await expect(tree.getByRole('treeitem', { name: 'Needle.ts' })).toHaveCount(0)
  await names.getByRole('button', { name: 'src/deep/Needle.ts' }).click()
  await expect(tree.getByRole('treeitem', { name: 'Needle.ts' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('viewer')).toBeVisible() // the file opens, and the results give way to it
  await page.getByRole('button', { name: 'Close file', exact: true }).click()
  await expect(names).toBeVisible()

  await page.getByLabel('Match case').check()
  await expect(names.getByRole('button')).toHaveCount(0)
  await page.getByLabel('Search file names and contents').fill('')
  await expect(page.getByTestId('results')).toHaveCount(0)
})

test('content search finds text in the real repository, and reports no match', async ({ page }) => {
  await addProject(page)
  await openFiles(page, 'origin')
  await expect(page.getByRole('tree', { name: 'Project files' }).getByRole('treeitem', { name: 'README.md' })).toBeVisible({ timeout: 30000 })
  const box = page.getByLabel('Search file names and contents')
  await box.fill('hello')
  const contents = page.getByTestId('content-results')
  await expect(contents.getByRole('button', { name: 'README.md' })).toBeVisible({ timeout: 30000 })
  await expect(contents.locator('.line', { hasText: 'hello' })).toBeVisible()
  await box.fill('definitely-not-in-the-repo')
  await expect(contents.getByText('No matches.')).toBeVisible({ timeout: 30000 })
})

test('a content search that fails shows its error', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/project-files', (route) => route.fulfill({ json: { files: ['a.txt'] } }))
  await page.route('**/api/project-search', (route) => route.fulfill({ status: 500, json: { error: 'grep exploded' } }))
  await openFiles(page, 'origin')
  await page.getByLabel('Search file names and contents').fill('abc')
  await expect(page.getByTestId('content-results').getByRole('alert')).toContainText('grep exploded')
})

// ---- Opening, editing and saving files

const tree = (page: Page) => page.getByRole('tree', { name: /files$/i })
const editorText = (page: Page) => page.locator('.cm-content')

/** The checkout folder of the nth task of the first project, as recorded in the saved state. */
async function checkoutPath(request: APIRequestContext, n = 0): Promise<string> {
  let path = ''
  await expect.poll(async () => {
    const state = JSON.parse(await (await request.get('/api/state', { headers: API })).text())
    path = state.projects[0]?.tasks[n]?.checkout?.path ?? ''
    return path
  }, { timeout: 30000 }).not.toBe('')
  return path
}

test('a file from the shared repository opens read-only, and Edit starts a task whose own checkout is edited', async ({ page, request }) => {
  const violations: string[] = []
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text()) })
  await addProject(page)
  await openFiles(page, 'origin')
  await tree(page).getByRole('treeitem', { name: 'README.md' }).click({ timeout: 30000 })
  const viewer = page.getByTestId('viewer')
  await expect(editorText(page)).toContainText('hello')
  await expect(editorText(page)).toHaveAttribute('contenteditable', 'false')
  await expect(viewer.getByRole('button', { name: 'Save' })).toHaveCount(0)

  await viewer.getByRole('button', { name: 'Edit' }).click()
  await expect(taskRow(page, 'Task 1')).toBeVisible() // a new task, shown as selected on the left
  await expect(page.getByRole('tree', { name: 'Task files' })).toBeVisible()
  await expect(editorText(page)).toContainText('hello', { timeout: 30000 }) // opened again, now from the task's own checkout
  await expect(editorText(page)).toHaveAttribute('contenteditable', 'true')
  await expect(page.getByTestId('viewer').getByRole('button', { name: 'Edit' })).toHaveCount(0)

  await editorText(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('added by hand')
  await expect(page.getByTestId('dirty')).toBeVisible()
  await page.getByTestId('viewer').getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()

  const dir = await checkoutPath(request)
  expect(fs.readFileSync(`${dir}/README.md`, 'utf8')).toContain('added by hand')
  // The shared repository is untouched: a second project-level view of the same file still shows the original.
  await page.locator('.project-row', { hasText: 'origin' }).click({ button: 'right' })
  await page.getByRole('menu').getByText('Files…').click()
  await tree(page).getByRole('treeitem', { name: 'README.md' }).click()
  await expect(editorText(page)).not.toContainText('added by hand')
  expect(violations).toEqual([]) // the editor works under the page's Content-Security-Policy
})

test('Files… on a task opens its working copy, writable straight away, and Ctrl/Cmd+S saves', async ({ page, request }) => {
  await addProject(page)
  await clickNewTask(page)
  const dir = await checkoutPath(request)
  fs.writeFileSync(`${dir}/brand-new.txt`, 'made by the agent\n') // files that are not committed show up too
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menu').getByText('Files…').click()
  await expect(page.getByRole('tree', { name: 'Task files' }).getByRole('treeitem', { name: 'README.md' })).toBeVisible({ timeout: 30000 })
  await page.getByLabel('Search file names and contents').fill('brand-new')
  await page.getByTestId('name-results').getByRole('button', { name: 'brand-new.txt' }).click()
  await expect(editorText(page)).toContainText('made by the agent')
  await expect(editorText(page)).toHaveAttribute('contenteditable', 'true')
  await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0)

  await editorText(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('more')
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  expect(fs.readFileSync(`${dir}/brand-new.txt`, 'utf8')).toBe('made by the agent\nmore')
})

test('saving a file edit updates the task row’s +/- count and describes the task as manually edited', async ({ page, request }) => {
  await addProject(page)
  await clickNewTask(page)
  await checkoutPath(request)
  await chooseFreeText(page) // a task shows its description once it has a type
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menu').getByText('Files…').click()
  await tree(page).getByRole('treeitem', { name: 'README.md' }).click()
  await expect(editorText(page)).toHaveAttribute('contenteditable', 'true')
  await expect(taskRow(page, 'Task 1').getByTestId('task-diffstat')).toHaveCount(0)

  await editorText(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('\nextra line')
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  await expect(taskRow(page, 'Task 1').getByTestId('task-diffstat')).toContainText('+')

  // Back to the chat: the description records the manual edit.
  await page.getByRole('button', { name: 'Close file view' }).click()
  await expect(page.locator('p.desc')).toHaveText('Manually edited README.md')
})

test('a content search result line opens the file at that line', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/project-files', (route) => route.fulfill({ json: { files: ['notes.txt'] } }))
  await page.route('**/api/project-search', (route) => route.fulfill({ json: { matches: [{ path: 'notes.txt', line: 60, text: 'line 60' }], truncated: false } }))
  await page.route('**/api/project-file', (route) => route.fulfill({ json: { kind: 'text', version: 'v', text: Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n') } }))
  await openFiles(page, 'origin')
  await page.getByLabel('Search file names and contents').fill('line 60')
  await page.getByTestId('content-results').getByRole('button', { name: /60\s*line 60/ }).click()
  await expect(page.locator('.cm-activeLine')).toHaveText('line 60')
})

test('files are highlighted by their extension, and binary or huge files are not opened', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/project-files', (route) => route.fulfill({ json: { files: ['a.py', 'b.png', 'c.log'] } }))
  await page.route('**/api/project-file', (route) => {
    const p = route.request().postDataJSON().path
    route.fulfill({ json: p === 'a.py' ? { kind: 'text', version: 'v', text: 'def f():\n    return 1\n' } : p === 'b.png' ? { kind: 'binary' } : { kind: 'large', size: 5 * 1024 * 1024 } })
  })
  await openFiles(page, 'origin')
  await tree(page).getByRole('treeitem', { name: 'a.py' }).click()
  await expect(editorText(page)).toContainText('def f():')
  await expect(editorText(page).locator('.cm-line span').first()).toBeVisible() // the Python highlighter has marked up the keywords
  await tree(page).getByRole('treeitem', { name: 'b.png' }).click()
  await expect(page.getByText('binary file')).toBeVisible()
  await tree(page).getByRole('treeitem', { name: 'c.log' }).click()
  await expect(page.getByText('too large to show (5120 KB)')).toBeVisible()
})

test('a binary file in a checkout can be opened in the system viewer, after a warning', async ({ page, request }) => {
  await addProject(page)
  await clickNewTask(page)
  await checkoutPath(request)
  const opened: any[] = []
  await page.route('**/api/open-file', (route) => { opened.push(route.request().postDataJSON()); return route.fulfill({ status: 204 }) })
  await page.route('**/api/checkout-file', (route) => route.fulfill({ json: { kind: 'binary' } }))
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menu').getByText('Files…').click()
  await tree(page).getByRole('treeitem', { name: 'README.md' }).click({ timeout: 30000 })
  const button = page.getByTestId('open-external')
  await expect(button).toBeVisible()

  // Declining the warning opens nothing.
  const messages: string[] = []
  page.once('dialog', (d) => { messages.push(d.message()); void d.dismiss() })
  await button.click()
  await expect.poll(() => messages.length).toBe(1)
  expect(messages[0]).toContain('Only open files you trust')
  expect(opened).toHaveLength(0)

  // Accepting asks the host to open that file of the checkout.
  page.once('dialog', (d) => void d.accept())
  await button.click()
  await expect.poll(() => opened.length).toBe(1)
  expect(opened[0].path).toBe('README.md')
})

test('the host refuses to open a file outside the checkouts', async ({ request }) => {
  const res = await request.post('/api/open-file', { headers: { 'x-tuska': '1' }, data: JSON.stringify({ cwd: '/etc', path: 'hosts' }) })
  expect(res.ok()).toBe(false)
})

test('saving over a file that changed on disk offers to overwrite or reload; unsaved edits are guarded', async ({ page, request }) => {
  await addProject(page)
  await clickNewTask(page)
  const dir = await checkoutPath(request)
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menu').getByText('Files…').click()
  await tree(page).getByRole('treeitem', { name: 'README.md' }).click({ timeout: 30000 })
  await expect(editorText(page)).toContainText('hello')

  await editorText(page).click()
  await page.keyboard.type('mine ')
  fs.writeFileSync(`${dir}/README.md`, 'the agent rewrote this\n')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('alert')).toContainText('changed on disk')
  expect(fs.readFileSync(`${dir}/README.md`, 'utf8')).toBe('the agent rewrote this\n') // nothing was overwritten

  await page.getByRole('button', { name: 'Reload from disk' }).click()
  await expect(editorText(page)).toContainText('the agent rewrote this')
  await expect(page.getByTestId('dirty')).toHaveCount(0)

  // Unsaved edits: refusing the prompt keeps them, accepting closes the file.
  await editorText(page).click()
  await page.keyboard.type('x')
  page.once('dialog', (d) => d.dismiss())
  await page.getByRole('button', { name: 'Close file', exact: true }).click()
  await expect(page.getByTestId('viewer')).toBeVisible()
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Close file', exact: true }).click()
  await expect(page.getByTestId('viewer')).toHaveCount(0)
  expect(fs.readFileSync(`${dir}/README.md`, 'utf8')).toBe('the agent rewrote this\n')
})

test('markdown headings are coloured, and the tree marks which files are text', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/project-files', (route) => route.fulfill({ json: { files: ['docs/guide.md', 'logo.png', 'data.bin2', 'src/main.py'] } }))
  await page.route('**/api/project-file', (route) => {
    const p = route.request().postDataJSON().path
    route.fulfill({ json: p === 'data.bin2' ? { kind: 'binary' } : { kind: 'text', version: 'v', text: '# Big title\n\nplain words\n\n### Smaller\n' } })
  })
  await openFiles(page, 'origin')
  await tree(page).getByRole('treeitem', { name: 'docs' }).click()
  await tree(page).getByRole('treeitem', { name: 'src' }).click()
  await expect(tree(page).getByRole('treeitem', { name: 'guide.md' })).toHaveAttribute('data-kind', 'text')
  await expect(tree(page).getByRole('treeitem', { name: 'main.py' })).toHaveAttribute('data-kind', 'text')
  await expect(tree(page).getByRole('treeitem', { name: 'logo.png' })).toHaveAttribute('data-kind', 'other')
  await expect(tree(page).getByRole('treeitem', { name: 'docs' })).toHaveAttribute('data-kind', 'dir')

  // A file the name doesn't give away is marked once opening it shows it is not text.
  await expect(tree(page).getByRole('treeitem', { name: 'data.bin2' })).toHaveAttribute('data-kind', 'text')
  await tree(page).getByRole('treeitem', { name: 'data.bin2' }).click()
  await expect(tree(page).getByRole('treeitem', { name: 'data.bin2' })).toHaveAttribute('data-kind', 'other')

  await tree(page).getByRole('treeitem', { name: 'guide.md' }).click()
  const colour = (loc: import('@playwright/test').Locator) => loc.evaluate((el) => getComputedStyle(el).color)
  const body = await colour(editorText(page))
  await expect.poll(async () => colour(editorText(page).locator('span', { hasText: 'Big title' }).last())).not.toBe(body)
  const h1 = await colour(editorText(page).locator('span', { hasText: 'Big title' }).last())
  const h3 = await colour(editorText(page).locator('span', { hasText: 'Smaller' }).last())
  expect(h3).not.toBe(h1) // levels differ
  expect(h3).not.toBe(body)
})

test('leaving a task while it is in the file view and coming back returns to the same file, with its latest content', async ({ page, request }) => {
  await addProject(page)
  await clickNewTask(page)
  const dir = await checkoutPath(request)
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menu').getByText('Files…').click()
  await page.getByRole('tree', { name: 'Task files' }).getByRole('treeitem', { name: 'README.md' }).click({ timeout: 30000 })
  await expect(editorText(page)).toContainText('hello')

  await clickNewTask(page) // another task, which is not in the file view
  await expect(page.getByRole('tree', { name: 'Task files' })).toBeHidden()
  fs.writeFileSync(`${dir}/README.md`, 'changed while away\n')

  await taskRow(page, 'Task 1').click()
  await expect(page.getByRole('tree', { name: 'Task files' })).toBeVisible()
  await expect(editorText(page)).toContainText('changed while away', { timeout: 30000 })
  await expect(page.getByTestId('viewer')).toContainText('README.md')

  // Closing the file view forgets it: the task comes back as its normal start page next time.
  await page.getByRole('button', { name: 'Close file view' }).click()
  await taskRow(page, 'Task 2').click()
  await taskRow(page, 'Task 1').click()
  await expect(page.getByRole('tree', { name: 'Task files' })).toHaveCount(0)
  await expect(page.getByTestId('viewer')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Close file view' })).toHaveCount(0)
})

test('leaving a task in the file view saves its edits without asking, and coming back restores scroll position and expanded folders', async ({ page, request }) => {
  page.on('dialog', (d) => { throw new Error(`unexpected dialog: ${d.message()}`) })
  await addProject(page)
  await clickNewTask(page)
  const dir = await checkoutPath(request)
  fs.mkdirSync(`${dir}/deep/er`, { recursive: true })
  fs.writeFileSync(`${dir}/deep/er/long.txt`, Array.from({ length: 400 }, (_, i) => `line ${i + 1}`).join('\n') + '\n')
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menu').getByText('Files…').click()
  const files = page.getByRole('tree', { name: 'Task files' })
  await files.getByRole('treeitem', { name: 'deep' }).click({ timeout: 30000 })
  await files.getByRole('treeitem', { name: 'er' }).click()
  await files.getByRole('treeitem', { name: 'long.txt' }).click()
  await expect(editorText(page)).toContainText('line 1')

  await editorText(page).click()
  await page.keyboard.press('ControlOrMeta+Home')
  await page.keyboard.type('EDIT ')
  await expect(page.getByTestId('dirty')).toBeVisible()
  await page.waitForTimeout(300) // let the editor finish scrolling the cursor into view
  await page.locator('.cm-scroller').evaluate((el) => { el.scrollTop = 3000 })
  await expect.poll(() => page.locator('.cm-scroller').evaluate((el) => el.scrollTop)).toBeGreaterThan(2000)

  await clickNewTask(page)
  await expect(files).toBeHidden()
  await expect.poll(() => fs.readFileSync(`${dir}/deep/er/long.txt`, 'utf8').startsWith('EDIT line 1')).toBe(true)

  await taskRow(page, 'Task 1').click()
  await expect(files.getByRole('treeitem', { name: 'long.txt' })).toBeVisible({ timeout: 30000 }) // folders are still open
  await expect(page.getByTestId('dirty')).toHaveCount(0)
  await expect.poll(() => page.locator('.cm-scroller').evaluate((el) => el.scrollTop)).toBeGreaterThan(2000)
})
