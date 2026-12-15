// Turns Playwright's JSON report into a Markdown summary for the GitHub Actions job page.
// Usage: node scripts/playwright-summary.mjs [report.json] [--quiet-if-missing]   (appends to $GITHUB_STEP_SUMMARY, else prints)
// A test that failed and then passed on its retry is listed as flaky, and also raised as a warning annotation on the run, so it
// shows on the run's page rather than only in the job summary.
import fs from 'node:fs'

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith('--')) ?? 'test-results/results.json'
const out = []
if (!fs.existsSync(file)) {
  if (args.includes('--quiet-if-missing')) process.exit(0) // the tests this job runs were skipped
  out.push('## Playwright', '', `No report found at \`${file}\`; the browser tests did not get as far as writing one.`)
} else {
  const report = JSON.parse(fs.readFileSync(file, 'utf8'))
  const failed = []
  const flaky = []
  const walk = (suite, titles) => {
    const here = suite.title && !suite.file ? [...titles, suite.title] : titles
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const name = [...here, spec.title].join(' › ')
        const where = `${spec.file}:${spec.line}`
        const error = t.results?.at(-1)?.error?.message?.replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0] ?? ''
        if (t.status === 'unexpected') failed.push({ name, where, error })
        else if (t.status === 'flaky') flaky.push({ name, where })
      }
    }
    for (const s of suite.suites ?? []) walk(s, here)
  }
  for (const s of report.suites ?? []) walk(s, [])

  const { expected = 0, unexpected = 0, flaky: nFlaky = 0, skipped = 0, duration = 0 } = report.stats ?? {}
  const esc = (s) => s.replace(/\|/g, '\\|')
  out.push(`## Playwright ${unexpected ? '❌' : '✅'}`, '', '| Passed | Failed | Flaky | Skipped | Duration |', '|---:|---:|---:|---:|---:|',
    `| ${expected} | ${unexpected} | ${nFlaky} | ${skipped} | ${(duration / 1000).toFixed(1)}s |`, '')
  if (failed.length) out.push('### Failed', '', ...failed.map((f) => `- **${esc(f.name)}** (\`${f.where}\`)${f.error ? `: ${esc(f.error)}` : ''}`), '')
  for (const f of flaky) console.log(`::warning title=Flaky test::${f.name} failed, then passed on retry (${f.where})`)
  if (flaky.length) out.push('### Flaky (passed on retry)', '', ...flaky.map((f) => `- ${esc(f.name)} (\`${f.where}\`)`), '')
}
const text = out.join('\n') + '\n'
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
else process.stdout.write(text)
