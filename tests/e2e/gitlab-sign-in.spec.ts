import { expect, test } from '@playwright/test'
import { addProject, clickNewTask, freshApp, mockClone } from './helpers'

// The backend is mocked throughout: what is tested here is what the interface offers and does, not GitLab itself
// (tests/unit/gitlab-auth.test.ts covers the OAuth exchange against a pretend GitLab).
const BASE = 'https://git.example.org'
const URI = 'http://127.0.0.1:7745/gitlab/callback'
const CLIENT = 'b'.repeat(64)
const accounts = (hosts: unknown[] = [], builtIn: string[] = []) => ({ enabled: true, redirectUri: URI, scope: 'read_api', builtIn, hosts })
const signedIn = { base: BASE, host: 'git.example.org', signedIn: true, user: 'ann', clientId: CLIENT, builtInClient: false, waiting: false }

test.beforeEach(async ({ page, request }) => freshApp(page, request))

/** A private GitLab project: anonymously its figures cannot be read. */
async function privateProject(page: import('@playwright/test').Page) {
  const asked = { n: 0, signedIn: false }
  await page.route('**/api/repo-stats', (route) => {
    asked.n++
    return route.fulfill({ json: asked.signedIn || asked.n === 1 // the first call is the wizard's own access check (see the test further down): "fine" here
      ? { issues: 4, ciQueued: 0, ciRunning: 0, errors: {}, issuesRepo: 'grp/proj', ciRepo: 'grp/proj', forge: 'GitLab', authenticated: true }
      : { errors: { issues: `404 Project Not Found (not signed in to ${BASE})` }, issuesRepo: 'grp/proj', ciRepo: 'grp/proj', forge: 'GitLab', authenticated: false, anonymousReason: `not signed in to ${BASE}`, signInHost: BASE } })
  })
  await mockClone(page)
  await addProject(page, `${BASE}/grp/proj.git`)
  return asked
}

test('a private GitLab project offers signing in; registering an application, then allowing access, loads its figures', async ({ page }) => {
  const asked = await privateProject(page)
  let listed = false
  const signInRequests: any[] = []
  await page.route('**/api/gitlab/accounts', (route) => route.fulfill({ json: listed ? accounts([signedIn]) : accounts() }))
  await page.route('**/api/gitlab/sign-in', (route) => {
    signInRequests.push(route.request().postDataJSON())
    listed = true // the "browser" comes straight back
    asked.signedIn = true
    return route.fulfill({ json: { authorizeUrl: 'about:blank' } })
  })

  await expect(page.getByText('status unavailable')).toBeVisible()
  await page.getByTestId('gitlab-sign-in-status').click()

  const dialog = page.getByTestId('gitlab-sign-in')
  await expect(dialog.getByRole('heading', { name: 'Sign in to git.example.org' })).toBeVisible()
  // No application is known for this GitLab yet, so it explains how to register one, with the exact redirect URI.
  await expect(dialog.getByTestId('gitlab-redirect-uri')).toHaveText(URI)
  await expect(dialog.getByRole('link', { name: /Open the applications page on git\.example\.org/ })).toHaveAttribute('href', `${BASE}/-/user_settings/applications`)
  const go = dialog.getByRole('button', { name: 'Sign in with GitLab' })
  await expect(go).toBeDisabled()
  await dialog.getByLabel('Application ID').fill('not valid!')
  await expect(dialog.getByText('That does not look like an Application ID.')).toBeVisible()
  await expect(go).toBeDisabled()
  await dialog.getByLabel('Application ID').fill(CLIENT)
  await expect(go).toBeEnabled()
  await go.click()

  // The sign-in finishes in the browser; the dialog notices, closes, and the figures are fetched again.
  await expect(dialog).toBeHidden({ timeout: 10000 })
  expect(signInRequests).toEqual([{ url: BASE, clientId: CLIENT }])
  await expect(page.getByText('4 open issues')).toBeVisible()
  await expect(page.getByTestId('gitlab-sign-in-status')).toHaveCount(0)
})

test('with an Application ID already known, signing in asks for nothing more', async ({ page }) => {
  await privateProject(page)
  const signInRequests: any[] = []
  await page.route('**/api/gitlab/accounts', (route) => route.fulfill({ json: accounts([{ base: BASE, host: 'git.example.org', signedIn: false, clientId: CLIENT, builtInClient: false, waiting: true }]) }))
  await page.route('**/api/gitlab/sign-in', (route) => { signInRequests.push(route.request().postDataJSON()); return route.fulfill({ json: { authorizeUrl: 'about:blank' } }) })

  await page.getByTestId('gitlab-sign-in-status').click()
  const dialog = page.getByTestId('gitlab-sign-in')
  await expect(dialog.getByText('Using application bbbbbbbb…')).toBeVisible()
  await expect(dialog.getByLabel('Application ID')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Sign in with GitLab' }).click()
  await expect(dialog.getByTestId('gitlab-waiting')).toBeVisible()
  expect(signInRequests).toEqual([{ url: BASE }])
})

test('a built-in application needs no setup at all', async ({ page }) => {
  await privateProject(page)
  await page.route('**/api/gitlab/accounts', (route) => route.fulfill({ json: accounts([], [BASE]) }))
  await page.getByTestId('gitlab-sign-in-status').click()
  const dialog = page.getByTestId('gitlab-sign-in')
  await expect(dialog.getByRole('button', { name: 'Sign in with GitLab' })).toBeEnabled()
  await expect(dialog.getByLabel('Application ID')).toHaveCount(0)
  await expect(dialog.getByTestId('gitlab-redirect-uri')).toHaveCount(0)
})

test('a refused or failed sign-in shows why and can be started again; Cancel just closes it', async ({ page }) => {
  await privateProject(page)
  await page.route('**/api/gitlab/accounts', (route) => route.fulfill({ json: accounts([{ base: BASE, host: 'git.example.org', signedIn: false, clientId: CLIENT, builtInClient: false, waiting: false, error: 'You did not allow Tuska to read from GitLab.' }]) }))
  await page.route('**/api/gitlab/sign-in', (route) => route.fulfill({ status: 400, json: { error: 'Another program is using port 7745 on this computer' } }))
  await page.getByTestId('gitlab-sign-in-status').click()
  const dialog = page.getByTestId('gitlab-sign-in')
  await dialog.getByRole('button', { name: 'Sign in with GitLab' }).click()
  await expect(dialog.getByRole('alert')).toContainText('port 7745')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('gitlab-sign-in-status')).toBeVisible() // still signed out
})

test('GitHub and public projects never show the sign-in link', async ({ page }) => {
  await page.route('**/api/repo-stats', (route) => route.fulfill({ json: { issues: 1, ciQueued: 0, ciRunning: 0, errors: {}, issuesRepo: 'me/thing', ciRepo: 'me/thing', forge: 'GitHub', authenticated: false } }))
  await mockClone(page)
  await addProject(page, 'https://github.com/me/thing.git')
  await expect(page.getByText('1 open issue')).toBeVisible()
  await expect(page.getByTestId('gitlab-sign-in-status')).toHaveCount(0)
})

test('the ticket list of a private GitLab project offers signing in, and lists again afterwards', async ({ page }) => {
  await page.route('**/api/repo-stats', (route) => route.fulfill({ json: { errors: {}, unsupported: true } }))
  await mockClone(page)
  await addProject(page, `${BASE}/grp/proj.git`)
  let ok = false
  await page.route('**/api/issues', (route) => ok
    ? route.fulfill({ json: { tracker: 'gitlab', trackerName: 'GitLab', project: 'grp/proj', hasMore: false, authenticated: true, issues: [{ id: '3', key: '#3', title: 'Private ticket', url: `${BASE}/grp/proj/-/issues/3`, state: 'open', labels: [], updatedAt: new Date().toISOString() }] } })
    : route.fulfill({ status: 400, json: { error: `404 Project Not Found (not signed in to ${BASE})` } }))
  await page.route('**/api/gitlab/accounts', (route) => route.fulfill({ json: ok ? accounts([signedIn]) : accounts([], [BASE]) }))
  await page.route('**/api/gitlab/sign-in', (route) => { ok = true; return route.fulfill({ json: { authorizeUrl: 'about:blank' } }) })

  await clickNewTask(page)
  await page.getByRole('button', { name: /Fix ticket \/ issue/ }).click()
  await expect(page.getByRole('alert')).toContainText('404 Project Not Found')
  await page.getByTestId('gitlab-sign-in-list').click()
  await page.getByTestId('gitlab-sign-in').getByRole('button', { name: 'Sign in with GitLab' }).click()
  await expect(page.getByText('Private ticket')).toBeVisible({ timeout: 10000 })
})

test('the Application ID box warns against the Secret, and refuses one when it is pasted', async ({ page }) => {
  await privateProject(page)
  await page.route('**/api/gitlab/accounts', (route) => route.fulfill({ json: accounts() }))
  await page.getByTestId('gitlab-sign-in-status').click()
  const dialog = page.getByTestId('gitlab-sign-in')
  // The warning is there before anything is typed, so it is read before the wrong thing is copied.
  await expect(dialog.getByTestId('gitlab-id-warning')).toContainText('not the Secret')
  const go = dialog.getByRole('button', { name: 'Sign in with GitLab' })
  await dialog.getByLabel('Application ID').fill(`gloas-${'a'.repeat(64)}`)
  await expect(dialog.getByTestId('gitlab-secret-warning')).toContainText('looks like the Secret')
  await expect(go).toBeDisabled()
  await dialog.getByLabel('Application ID').fill(CLIENT)
  await expect(dialog.getByTestId('gitlab-secret-warning')).toHaveCount(0)
  await expect(go).toBeEnabled()
})

test('the new project wizard offers signing in when its error says GitLab needs it, and the dialog opens over it', async ({ page }) => {
  await page.route('**/api/probe', (route) => route.fulfill({ status: 400, json: { error: `404 Project Not Found (not signed in to ${BASE})` } }))
  await page.route('**/api/gitlab/accounts', (route) => route.fulfill({ json: accounts([], [BASE]) }))
  await page.getByRole('button', { name: '+ Add project' }).click()
  const wizard = page.getByRole('dialog', { name: /project/i }).first()
  await wizard.getByLabel('Origin repository URL').fill(`${BASE}/grp/proj.git`)
  await wizard.getByRole('button', { name: 'Clone >' }).click()
  await expect(wizard.getByRole('alert')).toContainText('404 Project Not Found')
  await wizard.getByTestId('gitlab-sign-in-wizard').click()
  await expect(page.getByTestId('gitlab-sign-in').getByRole('button', { name: 'Sign in with GitLab' })).toBeEnabled()
})

test('the wizard opens the sign-in right after step 1 when the clone worked but GitLab refuses anonymous reads', async ({ page }) => {
  await page.route('**/api/repo-stats', (route) => route.fulfill({ json: { errors: { issues: `404 Project Not Found (not signed in to ${BASE})` }, forge: 'GitLab', authenticated: false, signInHost: BASE } }))
  await page.route('**/api/gitlab/accounts', (route) => route.fulfill({ json: accounts([], [BASE]) }))
  await mockClone(page)
  await page.getByRole('button', { name: '+ Add project' }).click()
  const wizard = page.getByRole('dialog', { name: /project/i }).first()
  await wizard.getByLabel('Origin repository URL').fill(`${BASE}/grp/proj.git`)
  await wizard.getByRole('button', { name: 'Clone >' }).click()
  await expect(page.getByTestId('gitlab-sign-in').getByRole('button', { name: 'Sign in with GitLab' })).toBeEnabled()
})

test('an ordinary clone failure in the wizard offers no GitLab sign-in', async ({ page }) => {
  await page.route('**/api/probe', (route) => route.fulfill({ status: 400, json: { error: 'fatal: repository not found' } }))
  await page.getByRole('button', { name: '+ Add project' }).click()
  const wizard = page.getByRole('dialog').first()
  await wizard.getByLabel('Origin repository URL').fill(`${BASE}/grp/proj.git`)
  await wizard.getByRole('button', { name: 'Clone >' }).click()
  await expect(wizard.getByRole('alert')).toContainText('repository not found')
  await expect(page.getByTestId('gitlab-sign-in-wizard')).toHaveCount(0)
})
