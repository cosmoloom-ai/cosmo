import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'code', include: ['tests/**/*.test.ts'], exclude: ['tests/app/**'], setupFiles: 'tests/setup.ts', testTimeout: 30_000 } },
      // The built app, used as a person would. A few at a time: each is a whole Electron.
      { test: { name: 'app', include: ['tests/app/**/*.test.ts'], globalSetup: 'tests/app/build.ts', testTimeout: 60_000, hookTimeout: 60_000, maxWorkers: 3, sequence: { groupOrder: 1 } } }
    ]
  }
})
