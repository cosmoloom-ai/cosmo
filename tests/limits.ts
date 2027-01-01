import fs from 'node:fs'

/**
 * How long a test waits for what happens by itself (`tests/setup.ts`, `vitest.config.ts`). Only a failure takes this long. GitHub's
 * computers are shared, and now and then ten times slower than usual: no test has a shorter limit of its own.
 */
export const PATIENCE_MS = 20_000

/** `ms` on a computer of one's own. On GitHub's only what grew out of all measure is found. */
export const within = (ms: number): number => (process.env.CI ? ms * 10 : ms)

/** Removes a folder of a test. Windows keeps one that a program still runs in or reads from, and ends programs a moment late. */
export const clear = (dir: string): Promise<void> => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
