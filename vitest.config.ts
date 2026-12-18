import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    environment: 'node',
    testTimeout: 30000,
    hookTimeout: 30000,
    pool: 'forks',
    // ABM_NO_REAL_TAILSCALE: only the fake Tailscale may run, never this PC's own (server/access.ts).
    env: { ABM_QUIET: '1', ABM_NO_REAL_TAILSCALE: '1' },
  },
});
