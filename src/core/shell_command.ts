/**
 * Program and arguments that run one command line in the system's shell, for `process.spawn`, `run` and `capture`. On Windows cmd.exe gets
 * the line as it is: with `/s` it takes away just the outer quotes.
 */
export const shellCommand = (line: string): [program: string, args: string[]] =>
  process.platform === 'win32' ? ['cmd.exe', ['/d', '/s', '/c', `"${line}"`]] : ['sh', ['-c', line]]
