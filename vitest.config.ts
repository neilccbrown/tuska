import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
    // The tests clone fixture repositories from disk, which the app itself refuses (see electron/gitUrl.ts).
    env: { TUSKA_ALLOW_LOCAL_GIT: '1', TUSKA_ENV_PASSTHROUGH: 'FAKE_CLAUDE_*' },
  },
})
