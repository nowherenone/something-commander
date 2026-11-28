import { defineConfig } from '@playwright/test'

/**
 * User-journey suite: launches the REAL built Electron app (off-screen) and
 * asserts what the panels show after each action — the things unit tests
 * cannot see (stale lists, unreachable rows, lost focus).
 *
 *   npm run build && npm run test:app
 */
export default defineConfig({
  testDir: './e2e-app',
  timeout: 60000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']]
})
