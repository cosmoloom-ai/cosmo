import { processTable, type ProcessTable } from '../process_table'
import { sleep } from '../util/async'
import { processAlive } from '../util/process_alive'
import type { ProcessTree } from './tree'

/** Time to end after it was asked to: a shell passes it on to its jobs first. What is left then is killed. */
const GRACE_MS = 250

export interface Ending {
  pid: number
  tree: ProcessTree
  /** Ask it to end; `group`: the process group that has its terminal, if it has one. */
  ask(group: number | undefined): void
  hasEnded(): boolean
}

/** Stop a program and everything it started, also what left its process group. Resolves when that is done. */
export async function endProgram({ pid, tree, ask, hasEnded }: Ending): Promise<void> {
  if (process.platform === 'win32') {
    // There is no way to ask there.
    await tree.kill()
    for (let waited = 0; waited < ENDS_ON_WINDOWS_MS && !hasEnded() && processAlive(pid); waited += 5) await sleep(5)
    return
  }
  // Read first: what a shell started belongs to it no longer once it ended.
  const before = await processTable(0).catch(() => null)
  if (!hasEnded()) ask(before?.get(pid)?.tpgid)
  await sleep(GRACE_MS)
  tree.kill()
  if (before) await killRest(before, pid)
  else if (!hasEnded()) signal(pid, 'SIGKILL')
}

export function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name)
  } catch {
    // It ended.
  }
}

/** The system ends what is killed a moment later. */
const ENDS_WITHIN_MS = 200
const ENDS_ON_WINDOWS_MS = 2000

/** Kill what still runs of the tree under `root`; an id that another program got meanwhile is left alone. */
async function killRest(before: ProcessTable, root: number): Promise<void> {
  const left = before.tree(root).filter((pid) => before.get(pid) && processAlive(pid))
  if (!left.length) return
  const now = await processTable(0).catch(() => before)
  const killed = left.filter((pid) => now.get(pid)?.started === before.get(pid)!.started)
  for (const pid of killed) signal(pid, 'SIGKILL')
  for (let waited = 0; waited < ENDS_WITHIN_MS && killed.some(processAlive); waited += 5) await sleep(5)
}
