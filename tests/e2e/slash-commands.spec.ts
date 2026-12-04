import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, prompt } from './helpers'

test('"/" completes commands Claude reported, hiding ones that do not work headlessly', async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)

  // Before anything has run there is no list from Claude yet, but the built-ins are already offered.
  const list = page.getByTestId('slash-completions')
  await prompt(page).fill('/')
  await expect(list.getByText('/model')).toBeVisible()
  await expect(list.getByText('/my-skill')).toHaveCount(0)
  await prompt(page).fill('')

  await ask(page, 'hello') // the first run reports the list of commands
  await prompt(page).fill('/')
  await expect(list).toBeVisible()
  await expect(list.getByText('/model')).toBeVisible()
  await expect(list.getByText('Show or switch the model')).toBeVisible()
  for (const hidden of ['/clear', '/doctor', '/remote-control', '/__internal']) await expect(list.getByText(hidden, { exact: true })).toHaveCount(0)

  // Typing narrows it; Tab completes (and does not send).
  await prompt(page).fill('/co')
  await expect(list.locator('li')).toHaveCount(2) // compact and code-review
  await prompt(page).press('Tab')
  await expect(prompt(page)).toHaveValue('/compact ')
  await expect(list).toBeHidden()

  // Arrow keys move, Enter completes rather than sending, Esc dismisses.
  await prompt(page).fill('/co')
  await prompt(page).press('ArrowDown')
  await prompt(page).press('Enter')
  await expect(prompt(page)).toHaveValue('/code-review ')
  await prompt(page).fill('/mo')
  await prompt(page).press('Escape')
  await expect(list).toBeHidden()
  await prompt(page).fill('no slash')
  await expect(list).toBeHidden()
})
