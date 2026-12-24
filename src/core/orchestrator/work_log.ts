import path from 'node:path'
import * as checkpoints from '../checkpoints'
import { checksIn, outcomeOf } from '../checks'
import { currentBranch, headCommit, sessionChanges } from '../git'
import { knowledge, type Ran } from '../knowledge'
import { logWarn } from '../store'
import { inside, reason } from '../util/paths'
import * as remote from '../remote'
import type { Run } from './run'
import type { Sessions } from './sessions'
import { entriesSinceAsked, sinceAsked } from './turns'

/** A file that a session changed; lines only where they are known. */
export interface Touched {
  path: string
  added: number | null
  removed: number | null
}

const NOTE_CHARS = 1200
/** Of what a check says about what went wrong. */
const FAILURE_CHARS = 1500

/** Which files a session changed since it was asked last, as paths in its folder. */
export async function touchedBy(run: Run): Promise<Touched[]> {
  const { cwd } = run.info
  const { placement, base, parent } = { ...run.spec, parent: run.info.parent }
  // In a folder of its own everything that changed is its work.
  if (placement === 'worktree' && base !== null) return (await sessionChanges(cwd, base)).map(({ path, added, removed }) => ({ path, added, removed }))
  // Others may work beside a helper: only what it wrote with its own tools is surely its work.
  if (parent === null && run.checkpointed !== null) {
    const ref = checkpoints.refName(run.id, run.checkpointed)
    if (await checkpoints.exists(cwd, ref)) return (await sessionChanges(cwd, ref)).map(({ path, added, removed }) => ({ path, added, removed }))
  }
  const files = new Set<string>()
  for (const item of sinceAsked(run)) if (item.type === 'diff') files.add(relative(cwd, item.file))
  return [...files].map((path) => ({ path, added: null, removed: null }))
}

const relative = (cwd: string, file: string): string => (path.isAbsolute(file) && inside(file, cwd) ? path.relative(cwd, file).replaceAll('\\', '/') : file)

/** The checks a session ran since it was asked last, and what came of each, in their order. */
export function checksOf(run: Run): Ran[] {
  const found: Ran[] = []
  for (const { ts, item } of entriesSinceAsked(run)) {
    if (item.type !== 'tool_call' || item.status === 'running') continue
    const { checks, tells } = checksIn(item.input, run.info.cwd)
    const ok = item.status === 'ok'
    // Of several that went wrong together nobody knows which.
    if (checks.length === 0 || (checks.length > 1 && !(ok && tells))) continue
    const outcome = outcomeOf(item.output ?? '', tells ? ok : null, FAILURE_CHARS)
    if (!outcome) continue
    // Counts are of the last one.
    checks.forEach((check, i) => found.push({ ...check, ...outcome, counts: i === checks.length - 1 ? outcome.counts : '', at: ts }))
  }
  return found.reverse()
}

/** Keeps what sessions did to the files of a project, and what its checks said, so that a later one finds it instead of finding it out. */
export class WorkLog {
  /** The state of the chat a session was noted at. */
  private readonly noted = new Map<string, number>()

  constructor(private readonly sessions: Sessions) {}

  /** Called when the state of a session changed. */
  look(run: Run): void {
    const { id, info } = run
    // One nobody looked at has nothing new, and stays unread.
    if (!this.sessions.config.project_context || (info.state !== 'idle' && info.state !== 'done') || !run.chatLoaded || remote.placeOf(info.cwd) !== null) return
    const revision = run.chat.revision()
    if (this.noted.get(id) === revision) return
    this.noted.set(id, revision)
    void this.note(run, lastWords(run), checksOf(run)).catch((e: unknown) => logWarn(`noting the work of ${id}: ${reason(e)}`))
  }

  private async note(run: Run, words: string | null, checks: Ran[]): Promise<void> {
    const { cwd, title } = run.info
    const files = (await touchedBy(run)).map(({ path }) => path).slice(0, 40)
    // A turn that changed and checked nothing leaves nothing.
    if ((files.length === 0 && checks.length === 0) || this.sessions.closed) return
    const [commit, branch] = await Promise.all([headCommit(cwd), currentBranch(cwd)])
    const [project, work] = [this.sessions.ws.root, { files, commit, branch, session: run.id }]
    if (checks.length > 0) await knowledge.checked(cwd, project, checks, work)
    if (files.length === 0 || words === null) return
    const text = words.length > NOTE_CHARS ? `${words.slice(0, NOTE_CHARS)}…` : words
    await knowledge.remember(cwd, project, { ...work, kind: 'handoff', title, text })
  }
}

function lastWords(run: Run): string | null {
  for (const item of sinceAsked(run)) if (item.type === 'agent_text' && item.text.trim()) return item.text.trim()
  return null
}
