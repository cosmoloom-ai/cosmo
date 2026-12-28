import fs from 'node:fs'
import path from 'node:path'
import { configDir } from './config/dir'
import { programDir } from './program_dir'
import { logWarn } from './store'
import { reason, slashes } from './util/paths'

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`

/**
 * The `cosmo` command as scripts by their file names: this program without its window, on the command's own code. Windows gets two: Git Bash,
 * in which agents there run what they run, finds no `.cmd` by its bare name.
 */
export function scripts(program: string, code: string, windows: boolean): Record<string, string> {
  const [exe, js] = windows ? [slashes(program), slashes(code)] : [program, code]
  const sh = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quoted(exe)} ${quoted(js)} "$@"\n`
  if (!windows) return { cosmo: sh }
  return { cosmo: sh, 'cosmo.cmd': `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${program.replaceAll('%', '%%')}" "${code.replaceAll('%', '%%')}" %*\r\n` }
}

/**
 * Puts the `cosmo` command where agents and terminals find it: the app writes it at every start, as the app may have moved, and only when it says
 * something else.
 */
export function installCli(): void {
  if (process.env.COSMO_CLI_DIR) return
  const folder = path.join(configDir(), 'bin')
  try {
    for (const [name, text] of Object.entries(scripts(process.execPath, path.join(programDir(), 'cli.js'), process.platform === 'win32'))) {
      const file = path.join(folder, name)
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) continue
      fs.mkdirSync(folder, { recursive: true })
      // A command that is being started reads either the old script or the new one.
      fs.writeFileSync(`${file}.new`, text, { mode: 0o755 })
      fs.renameSync(`${file}.new`, file)
    }
    process.env.COSMO_CLI_DIR = folder
  } catch (e) {
    logWarn(`the cosmo command: ${reason(e)}`)
  }
}
