import path from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
    env: {
      // The tests clone fixture repositories from disk, which the app itself refuses (see electron/gitUrl.ts).
      TUSKA_ALLOW_LOCAL_GIT: '1',
      TUSKA_ENV_PASSTHROUGH: 'FAKE_CLAUDE_*',
      // Git sees only tests/fixtures/gitconfig, not the machine's own settings (line-ending conversion, for one).
      GIT_CONFIG_GLOBAL: path.resolve(__dirname, 'tests/fixtures/gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
    },
  },
})
