import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, prompt, taskRow } from './helpers'

/**
 * Regression: the dev server restarting (tsx watch does this on every backend edit) makes the proxy answer the event
 * stream with an error. The browser does not retry after an error response, so every later run looked like "Working…"
 * for ever, although the agent had finished.
 */
/** The first two connection attempts hit a URL that answers with an error status, as the proxy does mid-restart. */
async function failFirstConnections(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    const Real = window.EventSource
    let attempts = 0
    ;(window as any).__eventSourceAttempts = () => attempts
    window.EventSource = class extends Real {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(attempts++ < 2 ? '/api/this-answers-with-an-error' : url, init)
      }
    } as typeof EventSource
  })
}

test('the event stream reconnects after an error response, so replies still arrive', async ({ page, request }) => {
  await failFirstConnections(page)
  await freshApp(page, request)
  await addProject(page)
  await page.waitForFunction(() => (window as any).__eventSourceAttempts() >= 3) // the retries, with back-off, got through
  await newTask(page)
  await ask(page, 'hello after a dropped stream')
  await expect(page.locator('.item.assistant')).toBeVisible({ timeout: 20000 })
  await expect(taskRow(page, 'Task 1').locator('svg.status')).not.toHaveClass(/running/)
})

test('a run whose output was missed while disconnected is reported, not left "Working…" for ever', async ({ page, request }) => {
  await failFirstConnections(page)
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
  // The fake agent finishes while the page is still retrying, so its events are lost; the reconnect then reports it.
  await ask(page, 'finished while disconnected', false)
  await expect(page.getByText(/connection to the local server dropped/)).toBeVisible({ timeout: 20000 })
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/error/)

  // The cut-off prompt can be sent again with one click, without touching what is typed in the prompt box.
  await prompt(page).fill('something else I was typing')
  await page.getByRole('button', { name: 'Resend last prompt' }).click()
  await expect(page.getByText('You said: finished while disconnected')).toBeVisible({ timeout: 20000 })
  await expect(page.getByRole('button', { name: 'Resend last prompt' })).toHaveCount(0)
  await expect(prompt(page)).toHaveValue('something else I was typing')
})
