import path from 'node:path'
import { configDir } from './config/dir'
import type { PacketRequest } from './knowledge/answers'
import type { CodeLinks } from './knowledge/code/links'
import type { CheckRun, NewNote } from './knowledge/memory'
import { type Place, type Ran, type Requests, Service } from './knowledge/service'
import { Thread } from './util/thread'
import { repoDir } from './worktrees/create'

export type { PacketRequest } from './knowledge/answers'
export type { CheckRun, NewNote } from './knowledge/memory'
export type { Ran } from './knowledge/service'

/** A first look at a very large project; the one who asks goes on without an answer then. */
const LONGEST_MS = 20_000
const thread = new Thread<Requests>('knowledge.js', () => new Service(), LONGEST_MS, 'The index of the project is not ready yet.')

/** `root`: the folder somebody works in. `project`: the workspace it belongs to; its memory is there for all its worktrees. */
const placeOf = (root: string, project: string): Place => {
  const base = path.join(configDir(), 'knowledge')
  return { root, index: repoDir(base, root), memory: repoDir(base, project) }
}

/**
 * What Cosmo knows about a project without asking a model: where things are in its code, what was decided, what was done. Agents get the part
 * that has to do with their work, so they need not find it out again and again.
 */
export const knowledge = {
  /** What an agent that is handed a task should know; null: nothing. */
  packet: (root: string, project: string, request: PacketRequest): Promise<string | null> => thread.ask('packet', placeOf(root, project), request),
  lookUp: (root: string, project: string, query: string): Promise<string> => thread.ask('lookUp', placeOf(root, project), query),
  remember: (root: string, project: string, note: NewNote): Promise<number> => thread.ask('remember', placeOf(root, project), note),
  checked: (root: string, project: string, runs: Ran[], work: Pick<NewNote, 'files' | 'commit' | 'branch' | 'session'>): Promise<void> => thread.ask('checked', placeOf(root, project), runs, work),
  checks: (root: string, project: string): Promise<CheckRun[]> => thread.ask('checks', placeOf(root, project)),
  links: (root: string, project: string, boxes: string[][]): Promise<CodeLinks> => thread.ask('links', placeOf(root, project), boxes),
  decisions: (root: string, project: string): Promise<number> => thread.ask('decisions', placeOf(root, project))
}
