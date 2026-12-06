import { CoverageReport } from 'monocart-coverage-reports'
import fs from 'node:fs'
import path from 'node:path'

const [, , nodeDir, browserDir, out] = process.argv
const mcr = new CoverageReport({
  name: 'End-to-end coverage', logging: process.env.COV_DEBUG ? 'debug' : 'info',
  outputDir: out,
  reports: ['console-summary', 'v8', 'json-summary', 'lcovonly'],
  // Keep our own code, whichever way it was loaded (the browser's URLs or the backend's file URLs).
  entryFilter: (e) => (!e.url.startsWith('file:') || e.url.startsWith(`file://${process.cwd()}/`)) && !/node_modules|type=style|\.css|\/tests\/|\/\.vite\/|@vite|@id\//.test(e.url) && /\/(src|electron|server)\//.test(e.url),
  sourceFilter: (p) => { const rel = path.isAbsolute(p) ? path.relative(process.cwd(), p) : p; return /^(src|electron|server)\//.test(rel) && !/node_modules/.test(rel) },
})
if (fs.existsSync(nodeDir)) await mcr.addFromDir(nodeDir)
for (const f of fs.existsSync(browserDir) ? fs.readdirSync(browserDir) : []) await mcr.add(JSON.parse(fs.readFileSync(path.join(browserDir, f), 'utf8')))
await mcr.generate()
