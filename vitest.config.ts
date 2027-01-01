import fs from 'node:fs'
import { defineConfig } from 'vitest/config'
import { PATIENCE_MS } from './tests/limits'

const CODE = { include: ['tests/**/*.test.ts'], exclude: ['tests/app/**'], setupFiles: 'tests/setup.ts', testTimeout: 60_000, hookTimeout: 60_000, expect: { poll: { timeout: PATIENCE_MS } } }

/** The tests of the code that ask which system they run on, or start a terminal: only they can go another way on another one. */
const ofTheSystem = (): string[] =>
  fs.globSync('tests/**/*.test.ts', { exclude: ['tests/app/**'] }).filter((file) => /process\.platform|util\/(terminal|windows)'/.test(fs.readFileSync(file, 'utf8'))).map((file) => file.replaceAll('\\', '/'))

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'code', ...CODE } },
      { test: { name: 'system', ...CODE, include: ofTheSystem() } },
      // The built app, used as a person would. A few at a time: each is a whole Electron, and Windows takes longer for each. What is asked again and again has as long as what is waited for on a page. GitHub's
      // computers draw without a graphics card, now and then a second late: there a test may try once more, and the list says which did.
      { test: { name: 'app', include: ['tests/app/**/*.test.ts'], globalSetup: 'tests/app/build.ts', testTimeout: 60_000, hookTimeout: 60_000, expect: { poll: { timeout: 5000 } }, retry: process.env.CI ? 1 : 0, maxWorkers: process.platform === 'win32' ? 2 : 3, sequence: { groupOrder: 1 } } }
    ]
  }
})
