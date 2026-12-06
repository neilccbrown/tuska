// Preloaded into the dev backend only. Playwright may stop it without letting it exit normally, which would lose its V8
// coverage, so write it out regularly (each flush also resets the counters, and the files merge in the report).
if (process.env.NODE_V8_COVERAGE && process.argv.some((a) => /dev-server/.test(a))) {
  const v8 = require('node:v8')
  setInterval(() => { try { v8.takeCoverage() } catch { /* shutting down */ } }, 2000).unref()
}
