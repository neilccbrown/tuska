import { expect, test, type Page } from '@playwright/test'
import { addProject, freshApp, newTask, prompt } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeDisabled()
})

/** Pastes (or drops) a file into the prompt box the way the browser would. */
async function give(page: Page, kind: 'paste' | 'drop', name: string, content = 'hello') {
  await prompt(page).evaluate((el, { kind, name, content }) => {
    const dt = new DataTransfer()
    dt.items.add(new File([content], name, { type: name.endsWith('.png') ? 'image/png' : 'text/plain' }))
    const ev = kind === 'paste' ? new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }) : new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })
    el.dispatchEvent(ev)
  }, { kind, name, content })
}

const chips = (page: Page) => page.getByTestId('attachments').locator('li')

test('a pasted file is attached, and the agent is told where to read it', async ({ page }) => {
  await prompt(page).fill('look at this')
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled({ timeout: 20000 }) // the clone is done
  await give(page, 'paste', 'shot.png')
  await expect(chips(page)).toHaveText(['shot.png×'])
  await prompt(page).press('Enter')
  const bubble = page.locator('.user-bubble')
  await expect(bubble).toContainText('Attached files')
  await expect(bubble).toContainText('.tuska-attachments/shot.png')
  await expect(chips(page)).toHaveCount(0) // cleared once sent
})

test('a dropped file attaches too, and a repeated name does not overwrite', async ({ page }) => {
  await prompt(page).fill('x')
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled({ timeout: 20000 })
  await give(page, 'drop', 'notes.txt', 'one')
  await give(page, 'drop', 'notes.txt', 'two')
  await expect(chips(page)).toHaveCount(2)
  await expect(chips(page).nth(1)).toContainText('notes-2.txt')
})

test('an attachment can be removed again', async ({ page }) => {
  await prompt(page).fill('x')
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled({ timeout: 20000 })
  await give(page, 'paste', 'a.txt')
  await expect(chips(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Remove a.txt' }).click()
  await expect(chips(page)).toHaveCount(0)
})

/** Types a prompt (which waits for the clone), attaches the files, sends, and returns the agent's reply text. */
async function sendWith(page: Page, files: [name: string, content?: string][]) {
  await prompt(page).fill('look at these')
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled({ timeout: 20000 })
  for (const [name, content] of files) await give(page, 'paste', name, content)
  await expect(chips(page)).toHaveCount(files.length)
  await prompt(page).press('Enter')
  await expect(page.locator('.user-bubble')).toContainText('look at these')
}

test('an image goes to the agent inline, as well as by path', async ({ page }) => {
  await sendWith(page, [['shot.png', 'pixels']])
  await expect(page.getByText('Saw 1 inline image(s): image/png 6 bytes.')).toBeVisible()
  await expect(page.locator('.user-bubble')).toContainText('.tuska-attachments/shot.png (image, attached to this message)')
})

test('other files, and images too big to send inline, are only given by path', async ({ page }) => {
  await sendWith(page, [['notes.txt'], ['huge.png', 'x'.repeat(4 * 1024 * 1024)]])
  const bubble = page.locator('.user-bubble')
  await expect(bubble).toContainText('.tuska-attachments/notes.txt')
  await expect(bubble).toContainText('.tuska-attachments/huge.png')
  await expect(bubble).not.toContainText('attached to this message')
  await expect(page.getByText('You said:')).toBeVisible()
  await expect(page.getByText('inline image(s)')).toHaveCount(0)
})
