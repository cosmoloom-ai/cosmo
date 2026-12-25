import { type ChildProcess, spawn } from 'node:child_process'
import { logWarn } from '../store/log'

/*
 * The guard ends what this process leaves behind when it is killed hard or crashes: an agent in the middle of its turn would go on, and
 * nobody could stop it. It is a small shell that waits for lines on its input: `+ 12` for a process group to watch over, `- 12` for one
 * that ended. The system closes that input when this process is gone, however it went. It starts with the first program it watches over.
 */

/** They are asked first: an agent ends its commands, which have groups of their own. What is left after two seconds is killed. */
const SCRIPT = `
groups=' '
while read -r sign group; do
  case $sign in
    +) groups="$groups$group " ;;
    -) groups="\${groups%% $group *} \${groups#* $group }" ;;
  esac
done
for group in $groups; do kill -TERM -$group; done
for i in 1 2 3 4 5 6 7 8 9 10; do
  left=
  for group in $groups; do kill -0 -$group && left="$left $group"; done
  groups=$left
  [ "$groups" ] || exit
  sleep 0.2
done
for group in $groups; do kill -KILL -$group; done`

const groups = new Set<number>()
let guard: ChildProcess | null = null

/** From now on the group `id` ends with this process, whatever ends that. Windows has no such groups; there the system ends a child with its parent. */
export function watchOver(id: number): void {
  if (process.platform === 'win32') return
  groups.add(id)
  if (guard) tell('+', id)
  else start()
}

/** It ended. Its id may be another program's soon. */
export function watchNoMore(id: number): void {
  if (groups.delete(id) && guard) tell('-', id)
}

const tell = (sign: '+' | '-', id: number): void => void guard!.stdin!.write(`${sign} ${id}\n`)

function start(): void {
  // In a session of its own, so that what is sent to this process and its group, or to its terminal, does not end the guard, too.
  const child = spawn('/bin/sh', ['-c', SCRIPT, 'cosmo-guard'], { cwd: '/', env: { PATH: process.env.PATH }, stdio: ['pipe', 'ignore', 'ignore'], detached: true })
  guard = child
  child.on('error', (e) => logWarn(`the guard did not start: ${e.message}`))
  // Somebody ended it: the next program starts another one, for all there are.
  child.on('exit', () => (guard = null))
  child.stdin!.on('error', () => {})
  child.unref()
  for (const id of groups) tell('+', id)
}
