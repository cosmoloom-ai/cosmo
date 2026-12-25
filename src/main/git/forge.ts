import type { DiffLine } from '../../core/git'
import type { Broken, Standing } from '../../core/pull_follow'
import type { ReviewVerb } from '../../core/review/github'
import { Emitter } from '../../core/util/emitter'
import type { IssueChange, IssueGroup, IssueList, IssuePage, IssueQuery, ListState, NewIssue, PullFile, PullPage, PullRow, RunPage, RunRow, WorkBrief } from '../../shared/forge'

/** What an agent is told about something on a forge, and the branch it is about. */
export interface ForgeBrief {
  title: string
  branch: string
  prompt: (checkout: string) => string
}

/**
 * What a repository has on its forge, or a tracker of issues: opened for one repository or site. A part it does not have is missing, and
 * so is a method for what it cannot do: the pages leave that out. `id` is the part of an id after the source's name. Errors carry a
 * `kind` the window knows (`missing`, `not_logged_in`, `not_connected`, `no_remote`…).
 */
export interface ForgeSource {
  pulls?: PullSource
  issues?: IssueSource
  runs?: RunSource
}

export interface PullSource {
  list(state: ListState): Promise<PullRow[]>
  get(id: string): Promise<Omit<PullPage, 'checkout' | 'can'>>
  comment(id: string, body: string): Promise<void>
  brief(id: string): Promise<WorkBrief>
  /** It can be merged from here (`hosting`). */
  merge?: true
  setOpen?(id: string, open: boolean): Promise<void>
  markReady?(id: string): Promise<void>
  files?(id: string): Promise<PullFile[]>
  fileDiff?(id: string, path: string): Promise<DiffLine[]>
  setViewed?(id: string, path: string, viewed: boolean): Promise<void>
  review?(id: string, verb: ReviewVerb, body: string): Promise<void>
  reply?(thread: string, body: string): Promise<void>
  resolve?(thread: string, resolved: boolean): Promise<void>
  react?(comment: number, content: string): Promise<void>
  /** Marks that it stands on top of the pull request its base belongs to. */
  stack?(id: string, below: string): Promise<void>
  /** True when it waits in a merge queue now. */
  mergeStack?(id: string): Promise<boolean>
  /** Its open comments, or one thread of them, for an agent. */
  commentsBrief?(id: string, thread: string | null): Promise<ForgeBrief>
  /** The failed checks with the ends of their logs, for an agent. */
  checksBrief?(id: string): Promise<ForgeBrief>
  /** What following it needs to know, in one look. */
  standing?(id: string): Promise<Standing>
  /** The ends of the logs of failed checks; empty where there are none to be had. */
  logs?(broken: readonly Broken[]): Promise<string>
}

export interface IssueSource {
  list(query: IssueQuery): Promise<IssueList>
  get(id: string): Promise<Omit<IssuePage, 'can'>>
  comment(id: string, body: string): Promise<void>
  brief(id: string): Promise<WorkBrief>
  setOpen?(id: string, open: boolean): Promise<void>
  edit?(id: string, title: string, body: string): Promise<void>
  update?(id: string, change: IssueChange): Promise<void>
  /** Teams or projects: what a list is narrowed to, and where a new issue goes. */
  groups?(): Promise<IssueGroup[]>
  types?(group: string): Promise<string[]>
  /** The id of the new one, and what people call it. */
  create?(issue: NewIssue): Promise<{ id: string; name: string }>
}

export interface RunSource {
  list(): Promise<RunRow[]>
  get(id: string): Promise<Omit<RunPage, 'checkout' | 'can'>>
  log(job: string): Promise<string>
  rerun?(id: string, failedOnly: boolean): Promise<void>
  cancel?(id: string): Promise<void>
  brief?(id: string): Promise<ForgeBrief>
}

/** The names of what a part of a source can do, out of `acts`. */
export const canOf = <Act extends string>(part: { [act in Act]?: unknown }, acts: readonly Act[]): Act[] => acts.filter((act) => part[act] !== undefined)

/** The source an id names, and what that calls it. */
export function splitId(id: string): [source: string, id: string] {
  const cut = id.lastIndexOf(':')
  return [id.slice(0, cut), id.slice(cut + 1)]
}

/** How often a list on screen is asked for again, and one in which something runs. */
const AGAIN_MS = 60_000
const AGAIN_RUNNING_MS = 15_000

/** Opens sources by name, and knows who looks at them. */
export class Forges extends Emitter<{ change: { root: string } }> {
  constructor(private readonly opener: (cwd: string, source: string) => Promise<ForgeSource>) {
    super()
  }

  /** The forge of the repository `cwd`, or a tracker. */
  open(cwd: string, source: string): Promise<ForgeSource> {
    return this.opener(cwd, source)
  }

  /** The source of something, and what that calls it. */
  async of({ cwd, id }: { cwd: string; id: string }): Promise<[source: ForgeSource, id: string]> {
    const [source, own] = splitId(id)
    return [await this.open(cwd, source), own]
  }

  /** Tells after something was done, and from time to time while somebody looks: `isRunning` says whether that is soon. */
  watch(root: string, isRunning: () => boolean, changed: () => void): () => void {
    let timer: NodeJS.Timeout
    const again = (): void => {
      timer = setTimeout(() => (changed(), again()), isRunning() ? AGAIN_RUNNING_MS : AGAIN_MS)
    }
    again()
    const off = this.on('change', (event) => {
      if (event.root === root) changed()
    })
    return () => (clearTimeout(timer), off())
  }
}
