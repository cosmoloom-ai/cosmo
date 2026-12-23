// Written for this benchmark. Runs tests of the packages that depend on how Hono works inside with Hono 4.
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const hono4: Plugin = {
  name: 'hono-4',
  enforce: 'pre',
  async resolveId(source) {
    if (!/^hono(\/|$)/.test(source)) return null
    // Vite looks from the root instead when this file does not exist.
    const from = `${import.meta.dirname}/.hono-4/node_modules/hono/package.json`
    const found = await this.resolve(source, from, { skipSelf: true })
    if (found && !found.id.includes('/.hono-4/')) {
      throw new Error(`${source} is not Hono 4: ${found.id}`)
    }
    return found
  },
}

const packages = [
  'otel',
  'prometheus',
  'bun-compress',
  'trpc-server',
  'sentry',
  'session',
  'structured-logger',
  'zod-validator',
]

export default defineConfig({
  test: {
    projects: packages.map((name) => ({
      extends: `./packages/${name}/vitest.config.ts`,
      root: `./packages/${name}`,
      plugins: [hono4],
      test: {
        name: `${name} with Hono 4`,
        exclude: ['**/hono-5.test.ts', '**/node_modules/**'],
      },
    })),
  },
})
