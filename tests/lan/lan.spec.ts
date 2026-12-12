import { SERVER_PORT, WEB_PORT, FIXTURE_URL } from './env'
import { registerLanSuite } from './suite'

// Started by playwright.lan.config.ts (npm run test:lan): the real `npm run dev` or `npm run dogfood` script, listening on every interface.
registerLanSuite({
  mode: process.env.TUSKA_LAN_MODE === 'dogfood' ? 'dogfood' : 'dev',
  baseURL: `http://127.0.0.1:${WEB_PORT}`,
  backendPort: SERVER_PORT,
  fixtureUrl: () => FIXTURE_URL,
  start: async () => undefined,
})
