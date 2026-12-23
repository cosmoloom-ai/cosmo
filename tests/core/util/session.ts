import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll } from 'vitest'

/** A folder of its own for each test file, which is also the home and the settings folder. Import this before any core module. */
export const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-')))
process.env.COSMO_CONFIG_DIR = path.join(root, 'config')
process.env.COSMO_HOME_DIR = path.join(root, 'home')
// Whatever moves an agent's own folder would lead to the user's real one.
for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'COPILOT_HOME', 'KIMI_CODE_HOME', 'XDG_DATA_HOME']) delete process.env[name]

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

let made = 0

/** A new empty folder. */
export function folder(name = 'work'): string {
  const dir = path.join(root, `${name}-${made++}`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** Write `content` (lines get their ends) to a file, with its folders. */
export function write(file: string, content: string | readonly string[]): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : content.map((line) => `${line}\n`).join(''))
  return file
}

/** Give `paths` a time `days` in the past. */
export function age(days: number, ...paths: string[]): void {
  const then = Date.now() / 1000 - days * 86_400
  for (const p of paths) fs.utimesSync(p, then, then)
}
