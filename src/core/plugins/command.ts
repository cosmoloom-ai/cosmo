import { statSync } from 'node:fs'
import path from 'node:path'
import { cosmoCli } from '../doctor/cosmo_cli'
import type { HookCommand } from './manifest'

const WINDOWS = process.platform === 'win32'

const isFile = (file: string): boolean => statSync(file, { throwIfNoEntry: false })?.isFile() ?? false

/**
 * Program and arguments that run one command line in the system's shell, for `process.spawn`, `run` and `capture`. On Windows cmd.exe gets
 * the line as it is: with `/s` it takes away just the outer quotes.
 */
export const shellCommand = (line: string): [program: string, args: string[]] => (WINDOWS ? ['cmd.exe', ['/d', '/s', '/c', `"${line}"`]] : ['sh', ['-c', line]])

/** Program and arguments of a plugin's command that runs in `cwd`. */
export function programArgs(command: HookCommand, cwd: string): [program: string, args: string[]] {
  if (typeof command === 'string') return shellCommand(command)
  const [program, ...args] = command
  if (!program) throw new Error('empty command')
  return [programForCwd(program, cwd), args]
}

/**
 * Where a plugin's program is: a relative path with a separator is in `cwd` (on Windows a bare name of a file there too, as Windows itself
 * would run it); anything else is looked for on PATH.
 */
function programForCwd(program: string, cwd: string): string {
  if (path.isAbsolute(program)) return program
  const separated = program.includes('/') || (WINDOWS && program.includes('\\'))
  return separated || (WINDOWS && isFile(path.join(cwd, program))) ? path.join(cwd, program) : program
}

/** The `cosmo` command, for what Cosmo writes into agents' settings. */
export function cosmoBinPath(): string {
  return cosmoCli() ?? 'cosmo'
}
