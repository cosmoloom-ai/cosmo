import os from 'node:os'
import { run } from '../process'

/**
 * Change refs in one transaction: all of them, or none when one is no longer what `commands` (as `git update-ref --stdin` takes them)
 * says it was. `message` goes to the reflog.
 */
export async function moveRefs(root: string, message: string, commands: string[]): Promise<void> {
  const args = ['-c', `core.hooksPath=${os.devNull}`, 'update-ref', '--no-deref', '-m', message, '--stdin']
  await run('git', args, { cwd: root, input: `${commands.join('\n')}\n`, limit: 30_000 })
}
