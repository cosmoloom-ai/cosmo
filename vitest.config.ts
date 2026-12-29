import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'code', include: ['tests/**/*.test.ts'], exclude: ['tests/app/**'], setupFiles: 'tests/setup.ts', testTimeout: 30_000, hookTimeout: 30_000 } },
      // The built app, used as a person would. A few at a time: each is a whole Electron, and Windows takes longer for each. What is asked again and again has as long as what is waited for on a page.
      { test: { name: 'app', include: ['tests/app/**/*.test.ts'], globalSetup: 'tests/app/build.ts', testTimeout: 60_000, hookTimeout: 60_000, expect: { poll: { timeout: 5000 } }, maxWorkers: process.platform === 'win32' ? 2 : 3, sequence: { groupOrder: 1 } } }
    ]
  }
})
