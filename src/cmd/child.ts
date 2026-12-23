import { spawn, type SpawnOptions } from '../core/process'
import { Exit } from './exit'

/** Runs `program` in this terminal and ends with its exit code. */
export async function become(program: string, args: string[], options: Omit<SpawnOptions, 'stdio'> = {}): Promise<void> {
  // Ctrl+C goes to the child too, which decides what it means.
  const ignore = (): void => {}
  process.on('SIGINT', ignore)
  try {
    const code = await new Promise<number>((resolve, reject) => {
      const child = spawn(program, args, { ...options, stdio: 'inherit' })
      child.on('error', (e) => reject(new Error(`could not start ${program}: ${e.message}`)))
      child.on('close', (status) => resolve(status ?? 1))
    })
    if (code !== 0) throw new Exit(code)
  } finally {
    process.off('SIGINT', ignore)
  }
}
