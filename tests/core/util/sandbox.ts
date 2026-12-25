import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll } from 'vitest'
import { launcher } from './windows'

/**
 * Import this before anything of Cosmo's: a temporary folder for everything the test writes, with Cosmo's settings and the user's home
 * in it, and none of the variables that point agents elsewhere or sign them in.
 */
export const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-')))
export const home = path.join(root, 'home')
export const bin = path.join(root, 'bin')
const temp = path.join(root, 'temp')
for (const dir of [home, bin, temp]) fs.mkdirSync(dir)

const AGENT_VARIABLES = /^(CLAUDE|CODEX|OPENAI|ANTHROPIC|GEMINI|GOOGLE|COPILOT|GH|GITHUB|CURSOR|GROK|XAI|KIMI|QWEN|KIRO|OPENCODE|PI|OP|AWS)_|^XDG_(CONFIG|DATA)_HOME$/
for (const name of Object.keys(process.env)) if (AGENT_VARIABLES.test(name)) delete process.env[name]
Object.assign(process.env, { COSMO_CONFIG_DIR: path.join(root, 'config'), COSMO_HOME_DIR: home, TMPDIR: temp, TEMP: temp, TMP: temp })

afterAll(async () => {
  for (let tries = 0; ; tries++) {
    try {
      return fs.rmSync(root, { recursive: true, force: true })
    } catch (e) {
      // Windows deletes no folder that a program still runs in, and ends programs a moment late.
      if (process.platform !== 'win32' || tries === 100) throw e
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
})

let folders = 0
/** A new empty folder. */
export function folder(name = 'dir'): string {
  const dir = path.join(root, `${name}-${folders++}`)
  fs.mkdirSync(dir)
  return dir
}

/** Writes a file with its folders; returns its path. */
export function write(file: string, text: string | Buffer = ''): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

export const read = (file: string): string => fs.readFileSync(file, 'utf8')
export const readJson = (file: string) => JSON.parse(read(file))

/** A stand-in for an agent's program, in `dir`: `script` runs in Node, with the arguments in `args`. Returns its path. */
export function program(name: string, script: string, dir = bin): string {
  const body = `const fs = require('fs'), path = require('path'), args = process.argv.slice(2)\n${script}\n`
  if (process.platform !== 'win32') {
    const file = write(path.join(dir, name), `#!${process.execPath}\n${body}`)
    fs.chmodSync(file, 0o755)
    return file
  }
  write(path.join(dir, `${name}.cjs`), body)
  const file = path.join(dir, `${name}.exe`)
  if (!fs.existsSync(file)) fs.copyFileSync(launcher(), file)
  return file
}
