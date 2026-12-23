import fs from 'node:fs'
import { AgentLines, fileKey } from '../../core/attribution'
import { samePath } from '../../core/git'
import { repository } from '../../core/git/places'
import type { RunInfo } from '../../core/orchestrator'
import type { ChatEntry } from '../../core/session'
import type { Author } from '../../shared/review'
import type { Sessions } from '../sessions'

/** What the sessions of one folder changed in it, as their chats tell. */
interface Known {
  lines: AgentLines
  /** The sessions that changed a file, by the file's key. */
  files: Map<string, Set<string>>
  /** How far each chat was read. */
  read: Map<string, { entries: number; revision: number }>
}

/** Who changed what in a folder several sessions share. */
export class Authors {
  private readonly known = new Map<string, Known>()

  constructor(private readonly sessions: Sessions) {}

  /** The sessions that work in `top`, the ones that changed something or still run. */
  of(root: string, top: string): { authors: Author[]; by: (file: string) => string[]; lines: AgentLines } {
    const runs = this.sessions.of(root).runs().filter((run) => worksIn(run.cwd || root, top))
    const known = this.readChats(root, top, runs)
    const wrote = new Set([...known.files.values()].flatMap((ids) => [...ids]))
    const authors = runs.filter((run) => wrote.has(run.id) || run.state === 'working' || run.state === 'waiting').map(({ id, title, agent }) => ({ run: id, title, agent }))
    return { authors, by: (file) => [...(known.files.get(fileKey(top, file) ?? '') ?? [])], lines: known.lines }
  }

  private readChats(root: string, top: string, runs: readonly RunInfo[]): Known {
    let known = this.known.get(top)
    const there = new Set(runs.map((run) => run.id))
    const orchestrator = this.sessions.of(root)
    const chats = runs.map((run) => ({ run, chat: orchestrator.chat(run.id) }))
    // A chat that got shorter was rewound: what it no longer tells is not known any more either.
    const isOld = known && (chats.some(({ run, chat }) => (chat?.entries.length ?? 0) < (known!.read.get(run.id)?.entries ?? 0)) || [...known.read.keys()].some((id) => !there.has(id)))
    if (!known || isOld) this.known.set(top, (known = { lines: new AgentLines(), files: new Map(), read: new Map() }))
    for (const { run, chat } of chats) {
      const last = known.read.get(run.id)
      if (!chat || last?.revision === chat.revision) continue
      this.add(known, top, run, chat.entries.slice(last?.entries ?? 0))
      known.read.set(run.id, { entries: chat.entries.length, revision: chat.revision })
    }
    return known
  }

  private add({ lines, files }: Known, top: string, { id }: RunInfo, entries: readonly ChatEntry[]): void {
    lines.addChat(top, id, entries)
    for (const { item } of entries) {
      const key = item.type === 'diff' ? fileKey(top, item.file) : null
      if (key !== null) files.set(key, (files.get(key) ?? new Set()).add(id))
    }
  }
}

/** A worktree can lie inside the main folder, and one that is gone counts for nothing. */
const worksIn = (cwd: string, top: string): boolean => samePath(cwd, top) || (fs.existsSync(cwd) && samePath(repository(cwd)?.top ?? cwd, top))
