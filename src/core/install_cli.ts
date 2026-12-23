import fs from 'node:fs'
import path from 'node:path'
import { configDir } from './config/dir'
import { programDir } from './program_dir'
import { logWarn } from './store'
import { reason } from './util/paths'

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`

/** The `cosmo` command as a script: this program without its window, on the command's own code. */
export function script(program: string, code: string, windows: boolean): string {
  if (windows) return `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${program.replaceAll('%', '%%')}" "${code.replaceAll('%', '%%')}" %*\r\n`
  return `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quoted(program)} ${quoted(code)} "$@"\n`
}

/**
 * Puts the `cosmo` command where agents and terminals find it: the app writes it at every start, as the app may have moved, and only when it says
 * something else.
 */
export function installCli(): void {
  if (process.env.COSMO_CLI_DIR) return
  const windows = process.platform === 'win32'
  const file = path.join(configDir(), 'bin', windows ? 'cosmo.cmd' : 'cosmo')
  const text = script(process.execPath, path.join(programDir(), 'cli.js'), windows)
  try {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      // A command that is being started reads either the old script or the new one.
      fs.writeFileSync(`${file}.new`, text, { mode: 0o755 })
      fs.renameSync(`${file}.new`, file)
    }
    process.env.COSMO_CLI_DIR = path.dirname(file)
  } catch (e) {
    logWarn(`the cosmo command: ${reason(e)}`)
  }
}
