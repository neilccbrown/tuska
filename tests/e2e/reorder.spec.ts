import { expect, test } from '@playwright/test'
import { addProject, freshApp, newTask, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
})

const names = (page: import('@playwright/test').Page) => page.locator('.task .name').allTextContents()

test('dragging a task reorders it, and click and right-click still work', async ({ page }) => {
  await newTask(page)
  await newTask(page)
  await newTask(page)
  await expect.poll(() => names(page)).toEqual(['Task 1', 'Task 2', 'Task 3'])

  // Drop Task 1 on the lower half of Task 3.
  const target = await taskRow(page, 'Task 3').boundingBox()
  await taskRow(page, 'Task 1').dragTo(taskRow(page, 'Task 3'), { targetPosition: { x: 20, y: target!.height - 3 } })
  await expect.poll(() => names(page)).toEqual(['Task 2', 'Task 3', 'Task 1'])

  // Drop Task 1 on the upper half of Task 2.
  await taskRow(page, 'Task 1').dragTo(taskRow(page, 'Task 2'), { targetPosition: { x: 20, y: 2 } })
  await expect.poll(() => names(page)).toEqual(['Task 1', 'Task 2', 'Task 3'])

  // Order survives a reload.
  await taskRow(page, 'Task 3').dragTo(taskRow(page, 'Task 1'), { targetPosition: { x: 20, y: 2 } })
  await expect.poll(() => names(page)).toEqual(['Task 3', 'Task 1', 'Task 2'])
  await page.waitForTimeout(800)
  await page.reload()
  await expect.poll(() => names(page)).toEqual(['Task 3', 'Task 1', 'Task 2'])

  // Plain click still selects; right-click still opens the menu.
  await taskRow(page, 'Task 2').click()
  await expect(taskRow(page, 'Task 2')).toHaveClass(/selected/)
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeVisible()
})
