import { expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { prependPath, test, type World } from './helpers'

// "Pick from GitHub" on page 1 of the add-project wizard. A stand-in `gh` is put first on the PATH: it answers the repository
// listing with what `gh api --paginate user/repos --jq ...` would print (one JSON object per line), so nothing reaches GitHub.

test.skip(process.platform === 'win32', 'the stand-in gh is a shell script')

const repos = [
  { fullName: 'me/alpha', url: 'https://github.com/me/alpha.git', description: 'The first one', private: false, fork: false },
  { fullName: 'me/secret-tool', url: 'https://github.com/me/secret-tool.git', description: '', private: true, fork: false },
  { fullName: 'some-org/widgets', url: 'https://github.com/some-org/widgets.git', description: 'Belongs to an org I am in', private: false, fork: true },
  { fullName: 'friend/shared-lib', url: 'https://github.com/friend/shared-lib.git', description: 'I was invited', private: false, fork: false },
]

async function launchWithGh(world: World, script: string) {
  const bin = path.join(world.scratch, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  return world.launch({}, (env) => prependPath(env, bin))
}

/** A `gh` that lists `repos` for the repository listing (logging how it was called), and succeeds quietly for anything else. */
const signedIn = `case "$*" in\n  *user/repos*) echo "$*" >> "$0.ran"; cat <<'EOF'\n${repos.map((r) => JSON.stringify(r)).join('\n')}\nEOF\n  ;;\n  *) exit 0 ;;\nesac`

test('a signed-in gh gives a button that lists every repository, filters by name, and fills in the origin', async ({ world }) => {
  const { page } = await launchWithGh(world, signedIn)
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  const pick = dialog.getByRole('button', { name: 'Pick from GitHub' })
  await expect(pick).toBeVisible()

  await pick.click()
  const group = dialog.getByRole('group', { name: 'Your GitHub repositories' })
  for (const r of repos) await expect(group).toContainText(r.fullName)
  await expect(group).toContainText('private')
  await expect(group).toContainText('fork')

  await group.getByRole('searchbox', { name: 'Filter by name' }).fill('WIDG') // case-insensitive
  await expect(group.getByRole('button')).toHaveCount(1)
  await expect(group).not.toContainText('me/alpha')

  await group.getByRole('searchbox', { name: 'Filter by name' }).fill('nothing-like-this')
  await expect(group).toContainText('No repositories match.')

  await group.getByRole('searchbox', { name: 'Filter by name' }).fill('shared')
  await group.getByRole('button', { name: /friend\/shared-lib/ }).click()
  await expect(group).toBeHidden()
  await expect(dialog.getByLabel('Origin repository URL')).toHaveValue('https://github.com/friend/shared-lib.git')

  // It asked for the repositories the user owns, collaborates on, and reaches through organisations.
  const asked = fs.readFileSync(path.join(world.scratch, 'bin', 'gh.ran'), 'utf8')
  expect(asked).toContain('affiliation=owner,collaborator,organization_member')
  expect(asked).toContain('--paginate')
})

test('Enter in the filter picks the first match, and does not submit the wizard', async ({ world }) => {
  const { page } = await launchWithGh(world, signedIn)
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Pick from GitHub' }).click()
  await dialog.getByRole('searchbox', { name: 'Filter by name' }).fill('secret')
  await page.keyboard.press('Enter')
  await expect(dialog.getByLabel('Origin repository URL')).toHaveValue('https://github.com/me/secret-tool.git')
  await expect(dialog.getByRole('heading')).toContainText(/New project/) // still on page 1, nothing cloned
})

test('without a gh login there is no button', async ({ world }) => {
  const { page } = await launchWithGh(world, 'echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4')
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Origin repository URL')).toBeVisible()
  // Give the listing time to have come back, then check that it did not bring the button.
  await page.waitForTimeout(1500)
  await expect(dialog.getByRole('button', { name: 'Pick from GitHub' })).toHaveCount(0)
})

test('a gh that prints rubbish gives no button, and the wizard still works by typing the URL', async ({ world }) => {
  const { page } = await launchWithGh(world, 'echo "<html>proxy login page</html>"')
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill('https://github.com/me/typed.git')
  await page.waitForTimeout(1500)
  await expect(dialog.getByRole('button', { name: 'Pick from GitHub' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Clone >' })).toBeEnabled()
})
