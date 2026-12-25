import { bin, program } from '../util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'vite'
import { afterAll, beforeAll } from 'vitest'
import * as term from '../../../src/core/term'

/** Builds `entry` as the app ships it, into a folder of the test. Returns the program's file. */
async function built(entry: string, name: string): Promise<string> {
  const outDir = path.join(bin, name)
  await build({
    configFile: false,
    logLevel: 'error',
    ssr: { noExternal: true, external: ['@napi-rs/keyring', 'node-pty'] },
    build: { ssr: entry, outDir, rollupOptions: { output: { format: 'es', entryFileNames: `${name}.mjs`, chunkFileNames: '[name]-[hash].mjs' } } }
  })
  return path.join(outDir, `${name}.mjs`)
}

/** Has the `cosmo` command for the agents of this test file to call. */
export function useCli(): void {
  beforeAll(async () => {
    const main = await built('src/cmd/main.ts', 'cosmo')
    const folder = path.dirname(main)
    if (process.platform === 'win32') {
      fs.writeFileSync(path.join(folder, 'cosmo.cmd'), `@"${process.execPath}" "${main}" %*\r\n`)
    } else {
      fs.writeFileSync(path.join(folder, 'cosmo'), `#!/bin/sh\nexec "${process.execPath}" "${main}" "$@"\n`, { mode: 0o755 })
    }
    process.env.COSMO_CLI_DIR = folder
  }, 60_000)
}

/** Runs the agents of this test file in a background core of its own, in `dir`; it ends with the file. */
export function useCore(dir: string): void {
  beforeAll(async () => {
    const main = await built('src/core/ptyd/main.ts', 'ptyd')
    // Its native part is loaded from beside it.
    fs.symlinkSync(path.resolve('node_modules'), path.join(path.dirname(main), 'node_modules'), 'junction')
    term.setBackgroundDir(dir)
    term.setBackground(true, main)
  }, 60_000)
  afterAll(() => term.quitCompletely())
}

/**
 * A stand-in agent. Its script runs in Node with
 * `cosmo(args, input)`: the command as an agent calls it, by its name; returns what it printed;
 * `hook(event)`: what Claude Code does for an event;
 * `hold(name)`: go no further before the test makes the file `name` in the agent's folder;
 * `note(name, text)`: add a line to the file `name` there;
 * `typed(line => …)`: hear every line typed into its terminal.
 */
export const agent = (name: string, script: string): string =>
  program(name, `
const { spawnSync } = require('child_process')
const here = (name) => path.join(process.cwd(), name)
// On Windows it is a batch file, which only a shell starts.
const cosmo = (args, input = '') => (process.platform === 'win32'
  ? spawnSync(process.execPath, [path.join(process.env.COSMO_CLI_DIR, 'cosmo.mjs'), ...args], { input, encoding: 'utf8' })
  : spawnSync('cosmo', args, { input, encoding: 'utf8' })).stdout
const hook = (event) => cosmo(['hook', 'claude'], JSON.stringify(event))
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const hold = (name) => { while (!fs.existsSync(here(name))) wait(20) }
const note = (name, text) => fs.appendFileSync(here(name), text + '\\n')
const typed = (hear) => require('readline').createInterface({ input: process.stdin, terminal: false }).on('line', hear)
${script}`)
