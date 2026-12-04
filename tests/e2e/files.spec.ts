import { expect, test } from '@playwright/test'
import { addProject, freshApp, taskRow } from './helpers'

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
  await expect(page.getByText('Select a task')).toHaveCount(0)

  await page.getByRole('button', { name: 'Close file view' }).click()
  await expect(tree).toBeHidden()
  await expect(page.getByText('Select a task')).toBeVisible()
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

  await page.getByRole('button', { name: 'New task' }).click()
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
