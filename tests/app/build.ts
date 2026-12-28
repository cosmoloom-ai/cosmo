/**
 * Builds the app once for all the tests that run it, in a folder of its own: runs beside each other do not disturb one another.
 * With `COSMO_PACKAGED` (the program of a packaged Cosmo) they run that one instead.
 */
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  interface ProvidedContext {
    build: string
    /** What signs the releases of the tests, as PEM. */
    releaseKey: string
  }
}

/** Puts a key of the tests where the built app has Cosmo's own, whose other half no test may have. Returns what signs for it. */
function changeUpdateKey(project: string, out: string): string {
  const own = /^[\da-f]{64}/im.exec(fs.readFileSync(path.join(project, 'resources/update-key.pub'), 'utf8'))![0]
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const ours = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('hex')
  let changed = 0
  for (const file of fs.readdirSync(path.join(out, 'main'), { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.js')).map((name) => path.join(out, 'main', name))) {
    const code = fs.readFileSync(file, 'utf8')
    if (!code.includes(own)) continue
    fs.writeFileSync(file, code.replaceAll(own, ours))
    changed++
  }
  if (changed === 0) throw new Error('the built app has no update key')
  return privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
}

export default function setup({ provide }: TestProject): () => void {
  if (process.env.COSMO_PACKAGED) {
    provide('build', '')
    provide('releaseKey', '')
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
  provide('releaseKey', changeUpdateKey(project, out))
  return () => fs.rmSync(out, { recursive: true, force: true })
}
