import { readingsIn } from '../diagrams'
import { headCommit, status } from '../git'
import { isCosmoState } from '../git/changes'
import { knowledge } from '../knowledge'
import { logWarn } from '../store'
import { sleep } from '../util/async'
import { reason } from '../util/paths'
import * as remote from '../remote'
import type { Run } from './run'
import type { Sessions } from './sessions'

/** A session begins without it when the project is not read by then: only the first time in a very large one. */
const LONGEST_MS = 4000
/** What the one that asks did last: older things say less about the work it hands over. */
const LAST_CALLS = 200
/** A greeting, "go on": nothing in the project is about it. */
const FEWEST_WORDS = 4

/** What goes to the agent of a new session with its first message, and is not shown as something the user said. Empty: nothing. */
export interface Briefing {
  /** The diagrams its task names. */
  design: string
  /** Where to begin in the code, and what is known about it. */
  project: string
}

export async function briefingFor(sessions: Sessions, run: Run): Promise<Briefing> {
  const task = run.spec.prompt.trim()
  if (!sessions.config.project_context || task.split(/\s+/).length < FEWEST_WORDS || run.isCommand(task)) return { design: '', project: '' }
  const [design, project] = await Promise.all([designsFor(sessions, task), projectFor(sessions, run, task)])
  return { design, project }
}

async function projectFor(sessions: Sessions, run: Run, task: string): Promise<string> {
  const asks = sessions.get(run.info.parent)
  // A new worktree holds what the folder of the one that asks held at its last commit, and that one is read already.
  const root = asks?.info.cwd ?? run.info.cwd
  if (remote.placeOf(root) !== null) return ''
  try {
    const [commit, changes] = await Promise.all([headCommit(root), run.spec.placement === 'worktree' ? [] : status(root).catch(() => [])])
    const request = { task, seen: asks ? callsOf(asks) : [], changed: changes.map(({ path }) => path).filter((path) => !isCosmoState(path)), commit }
    const found = await Promise.race([knowledge.packet(root, sessions.ws.root, request), sleep(LONGEST_MS).then(() => null)])
    return found === null ? '' : `\n\n${found}`
  } catch (e) {
    logWarn(`what is known about ${root}: ${reason(e)}`)
    return ''
  }
}

/** What the diagrams show that the task names: the design the user made is said, not looked for. */
async function designsFor(sessions: Sessions, task: string): Promise<string> {
  const read = await readingsIn(sessions.ws.store, task).catch(() => [])
  if (read.length === 0) return ''
  return `\n\n<design>\nWhat the diagram shows, from its file as it is now. It is the user's: follow it, and say where the code cannot. Name the files that carry out a node in its \`data.code\` when they are not there yet (\`diagram_save\` with the key and only what changes).\n${read.join('\n\n')}\n</design>`
}

/** What an agent ran and opened, as the chat says it. */
function callsOf({ chat }: Run): string[] {
  const calls: string[] = []
  for (const { item } of chat.entries().slice(-LAST_CALLS * 3)) if (item.type === 'tool_call') calls.push(item.input)
  return calls.slice(-LAST_CALLS)
}
