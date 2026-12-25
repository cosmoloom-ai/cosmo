import path from 'node:path'
import { repository } from '../git'
import { now } from '../model'
import { Roots, type SessionFile, sessionFiles } from '../session/session_files'
import { SessionSummary, summaryOf } from '../session/session_list'
import { dayOf, type Stats, usedIn } from '../session/stats'
import * as taskFolders from '../task_folders'
import { mapLimit } from '../util/async'
import { list, projectIn } from '../worktrees'
import { repoDir } from '../worktrees/create'
import type { SessionDb } from './session_db'

/**
 * What the agents used in a project: in its folder and in its worktrees, also those that are gone, whether Cosmo started them or not.
 * Claude Code and Codex keep records of all their requests; what the others used is known from what they tell Cosmo.
 */
export class ProjectUsage {
  constructor(
    private readonly root: string,
    private readonly worktreeBase: () => string,
    private readonly db: SessionDb
  ) {}

  /** In the last `days` days, today included; null: ever. */
  async read(days: number | null): Promise<Stats> {
    await this.count()
    return this.db.usage(days === null ? '' : firstOf(days))
  }

  /** Brings the table up to date with the agents' records. */
  private async count(): Promise<void> {
    const [all, belongs] = await Promise.all([sessionFiles(Roots.user(), 0), this.filter()])
    const mine = await mapLimit(all, 16, async (file): Promise<SessionFile[]> => {
      const summary = await summaryOf(file)
      return summary && belongs(summary) ? [file] : []
    })
    const files = mine.flat()
    const used = await usedIn(files)
    this.db.putUsage(files.map(({ path: file, agent }, i) => ({ agent, conversation: path.basename(file, '.jsonl'), rows: used[i]! })))
  }

  private async filter(): Promise<(summary: SessionSummary) => boolean> {
    const { root } = this
    const own = this.db.conversations()
    const worktrees = repository(root) ? (await list(root)).map((one) => projectIn(root, one.path)) : []
    const folders = [root, repoDir(this.worktreeBase(), root), ...worktrees, ...taskFolders.list(root).map((one) => one.task_root)]
    return (summary) => own.has(summary.id) || folders.some((folder) => SessionSummary.inside(summary, folder))
  }
}

/** The date of the first of the last `days` days. */
function firstOf(days: number): string {
  const today = new Date(now() * 1000)
  return dayOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1), 12).getTime() / 1000)
}
