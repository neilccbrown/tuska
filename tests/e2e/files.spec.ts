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
