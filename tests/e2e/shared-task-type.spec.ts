import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, prompt } from './helpers'

const API = { 'x-tuska': '1' }

test('a task with messages keeps its conversation when another client, emptying its box late, removes the type', async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
  await ask(page, 'first')

  const saved = async () => (await (await request.get('/api/state', { headers: API })).json()).projects[0]
  await expect.poll(async () => (await saved()).tasks[0].status).toBe('done')
  const project = await saved()
  const p = ['projects', { k: project.id }, 'tasks', { k: project.tasks[0].id }, 'type']
  const res = await request.post('/api/state/changes', { headers: API, data: { client: 'a-second-client-0001', base: 0, ops: [{ p, del: true }] } })
  expect(res.ok()).toBe(true)

  // The type is put back and saved, rather than the picker covering the conversation.
  await expect.poll(async () => (await saved()).tasks[0].type).toBe('prompt')
  await expect(page.getByText('You said: first')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'What kind of task is this?' })).toHaveCount(0)
  await ask(page, 'second')
  await expect(prompt(page)).toHaveValue('')
})
