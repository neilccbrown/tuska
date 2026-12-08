import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, prompt } from './helpers'

const HINT = 'Ctrl-Space: “run the tests”'

test('offers the predicted next prompt under the placeholder, and Ctrl-Space fills it in', async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
  const box = prompt(page)

  // Nothing to offer before anything has been sent: Ctrl-Space does nothing.
  await expect(box).toHaveAttribute('placeholder', 'Describe what you want done')
  await box.press('Control+Space')
  await expect(box).toHaveValue('')

  await ask(page, 'hello [suggest:run the tests]')
  await expect(box).toHaveAttribute('placeholder', new RegExp(`^Prompt \\(.*\\)\n${HINT}$`))

  // Text already typed is left alone.
  await box.fill('my own')
  await box.press('Control+Space')
  await expect(box).toHaveValue('my own')
  await box.fill('')

  // It is saved with the task, so a reload keeps it.
  await page.waitForTimeout(1000)
  await page.reload()
  await expect(box).toHaveAttribute('placeholder', new RegExp(HINT))

  // Filled in, not sent.
  await box.press('Control+Space')
  await expect(box).toHaveValue('run the tests')

  // Sending anything retires it; this reply predicts nothing.
  await box.fill('')
  await ask(page, 'thanks')
  await expect(box).toHaveAttribute('placeholder', /^Prompt \([^\n]*\)$/)
})

test('a follow-up sent while the previous run is still finishing up goes through', async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
  await ask(page, 'first [linger] [suggest:stale idea]')
  await ask(page, 'second')
  await expect(page.getByText('still working on the previous prompt')).toHaveCount(0)
  await page.waitForTimeout(5500) // past when the first run would have made its prediction
  await expect(prompt(page)).not.toHaveAttribute('placeholder', /stale idea/)
})
