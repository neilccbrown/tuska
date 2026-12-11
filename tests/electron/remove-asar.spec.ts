import { expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { createPackage } from '@electron/asar'
import { addProject, newTask } from '../e2e/helpers'
import { checkoutPath, repoWith, test } from './helpers'

// Electron's fs opens any *.asar as an archive and then cannot delete it (EPERM, file held open). Every checkout that
// has node_modules/electron in it contains one (default_app.asar), so removing such a checkout used to fail. Plain Node
// does not behave like this, so it takes the real app to show it.

const api = <T>(page: Page, name: string, ...args: unknown[]) =>
  page.evaluate(({ name, args }) => (window as unknown as { electronAPI: Record<string, (...a: unknown[]) => Promise<unknown>> }).electronAPI[name](...args), { name, args }) as Promise<T>

test('a checkout containing an .asar archive can be removed', async ({ world }) => {
  test.setTimeout(180_000)
  const { page } = await world.launch()
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  const cwd = await checkoutPath(page)

  // A real archive, where node_modules/electron keeps its own.
  const src = path.join(world.userData, 'asar-src')
  fs.mkdirSync(src, { recursive: true })
  fs.writeFileSync(path.join(src, 'main.js'), '// hi\n')
  const dir = path.join(cwd, 'node_modules', 'electron', 'dist', 'resources')
  fs.mkdirSync(dir, { recursive: true })
  const asar = path.join(dir, 'default_app.asar')
  await createPackage(src, asar)
  fs.chmodSync(asar, 0o444)
  // Electron's own, as node_modules/electron ships it.
  // (On macOS it sits inside the app bundle.)
  const own = [
    'node_modules/electron/dist/resources/default_app.asar',
    'node_modules/electron/dist/Electron.app/Contents/Resources/default_app.asar',
  ].map((p) => path.resolve(p)).find((p) => fs.existsSync(p))!
  fs.copyFileSync(own, path.join(dir, 'other.asar'))
  // Opening it through Electron's fs, as anything walking the checkout would, is what holds the file.

  await api(page, 'removeCheckout', cwd, true)
  expect(fs.existsSync(cwd)).toBe(false)
})
