/**
 * Builds the app once for all the tests that run it, in a folder of its own: runs beside each other do not disturb one another.
 * With `COSMO_PACKAGED` (the program of a packaged Cosmo) they run that one instead.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  interface ProvidedContext {
    build: string
  }
}

export default function setup({ provide }: TestProject): () => void {
  if (process.env.COSMO_PACKAGED) {
    provide('build', '')
    return () => {}
  }
  const project = path.resolve(import.meta.dirname, '../..')
  // Inside the project, so the built files find `node_modules`.
  const out = fs.mkdtempSync(path.join(project, 'node_modules/.cosmo-test-'))
  const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(project, 'node_modules/electron-vite/bin/electron-vite.js'), 'build', '--outDir', out], { cwd: project, encoding: 'utf8' })
  if (status !== 0) {
    fs.rmSync(out, { recursive: true, force: true })
    throw new Error(`the app does not build:\n${stderr || stdout}`)
  }
  provide('build', out)
  return () => fs.rmSync(out, { recursive: true, force: true })
}
