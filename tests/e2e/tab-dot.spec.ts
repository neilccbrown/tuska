import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask } from './helpers'

// Headless pages always report focus, so the test says whether the user is looking.
test.beforeEach(async ({ page, request }) => {
  await page.addInitScript(() => { document.hasFocus = () => !(window as { away?: boolean }).away })
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

const icons = (page: Page) => page.locator('link[rel="icon"]').evaluateAll((els) => els.map((el) => el.getAttribute('href')!))
const dotted = async (page: Page) => (await icons(page)).every((href) => href.startsWith('data:image/png'))
const leave = (page: Page) => page.evaluate(() => { (window as { away?: boolean }).away = true })
const comeBack = (page: Page) => page.evaluate(() => { (window as { away?: boolean }).away = false; window.dispatchEvent(new Event('focus')) })

test('a task finishing while the user is away dots the tab icon until they return', async ({ page }) => {
  const plain = await icons(page)
  await ask(page, 'slow one', false)
  await leave(page)
  expect(await icons(page)).toEqual(plain) // still working
  await expect.poll(() => dotted(page)).toBe(true)

  await comeBack(page)
  expect(await icons(page)).toEqual(plain)
  // The finished task does not bring the dot back.
  await leave(page)
  await page.waitForTimeout(500)
  expect(await icons(page)).toEqual(plain)
  // Another run of it does.
  await comeBack(page)
  await ask(page, 'slow again', false)
  await leave(page)
  await expect.poll(() => dotted(page)).toBe(true)
})

test('a task finishing while the user is looking leaves the tab icon alone', async ({ page }) => {
  const plain = await icons(page)
  await ask(page, 'hello')
  await leave(page)
  await page.waitForTimeout(500)
  expect(await icons(page)).toEqual(plain)
})
