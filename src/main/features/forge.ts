import { workspace_trust } from '../../core/config'
import { type RateLimit, rateLimit } from '../../core/gh_actions'
import { type DiffLine, userAsked } from '../../core/git'
import * as integrations from '../../core/integrations'
import { moveCard } from '../../core/integrations/gh_projects'
import type { ReviewVerb } from '../../core/review/github'
import type { Action } from '../../core/sc_ai'
import { Emitter } from '../../core/util/emitter'
import type { FollowState } from '../../shared/pull_follow'
import type {
  Board, BoardName, Count, ForgeKey, ForgePlaces, IssueAct, IssueChange, IssueGroup, IssueList, IssueListKey, IssuePage, ListKey, NewIssue, Outcome, PullAct, PullFile, PullPage, PullRow, RunAct, RunPage, RunRow, WorkBrief
} from '../../shared/forge'
import type { App } from '../app'
import { canOf, type ForgeBrief, type ForgeSource, splitId } from '../git/forge'
import { Counts } from '../git/counts'
import { board, boardNames } from '../git/github'
import { folderOf, noCheckout, placesOf, repositoryOf } from '../git/places'
import type { PullKey } from '../git/pull_follow'
import { tellAgent } from '../git/tell'
import { snapshot } from '../ipc/live'
import { text } from '../text'

const PULL_ACTS: readonly PullAct[] = ['files', 'review', 'merge', 'setOpen', 'markReady', 'stack', 'commentsBrief', 'checksBrief', 'standing']
const ISSUE_ACTS: readonly IssueAct[] = ['setOpen', 'edit', 'update']
const RUN_ACTS: readonly RunAct[] = ['rerun', 'cancel', 'brief']

/** A repository of a project, and a source by its name. */
type SourceKey = Pick<ListKey, 'root' | 'cwd' | 'source'>
type RepositoryKey = Pick<ListKey, 'root' | 'cwd'>

/** What a page asks for; a service without it is not asked. */
function having<T>(part: T | undefined): T {
  if (part === undefined) throw new Error(text('forge.cannot'))
  return part
}

/** Pull requests, issues and CI runs of a project's repositories and of the trackers: lists, pages, and what the user does with them. */
export const forgeFeature = (app: App) => {
  const { git: repo } = app
  const { forges } = repo
  const chosen = new Emitter<{ change: void }>()
  const counts = new Counts(forges)
  // What could not be read in a folder nobody trusted, or without a sign-in, can be now.
  const again = (): void => app.workspaces.all().forEach(({ root }) => forges.emit('change', { root }))
  workspace_trust.onChange(again)
  integrations.onChange(again)

  /** What the user asked for; the lists and pages that show it are read again after it. */
  const doing = <T>({ root, cwd, id }: ForgeKey, work: (source: ForgeSource, id: string) => Promise<T> | undefined): Promise<T> => {
    app.workspaces.get(root)
    return userAsked(async () => {
      try {
        const [source, own] = await forges.of({ cwd, id })
        return await having(work(source, own))
      } finally {
        forges.emit('change', { root })
      }
    })
  }
  /** Something the user looks at more closely: nothing changes by it. */
  const looking = <T>({ root, cwd, id }: ForgeKey, look: (source: ForgeSource, id: string) => Promise<T> | undefined): Promise<T> => {
    app.workspaces.get(root)
    return userAsked(async () => having(look(...(await forges.of({ cwd, id })))))
  }
  const sourceOf = ({ root, cwd, source }: SourceKey): Promise<ForgeSource> => (app.workspaces.get(root), forges.open(cwd, source))
  /** Hands something of a branch to the agent in its checkout; the session that has it. */
  const tell = async (key: ForgeKey, action: Action, briefOf: (source: ForgeSource, id: string) => Promise<ForgeBrief> | undefined): Promise<string> => {
    const { title, branch, prompt } = await looking(key, briefOf)
    const cwd = await userAsked(() => folderOf(key.cwd, branch))
    if (cwd === null) throw noCheckout(branch)
    return tellAgent(repo, { root: key.root, cwd, run: null, title, action, prompt: prompt(cwd) })
  }
  const pullOf = ({ root, cwd, id }: ForgeKey): PullKey => ({ root: app.workspaces.get(root).root, cwd, number: Number(splitId(id)[1]) })
  /**
   * A page or a list that is read again from time to time while it is on screen, sooner while something in it runs. `isOld`: whether
   * what it shows changed on this computer, which no service tells.
   */
  const page = <K extends { root: string }, T>(read: (key: K) => Promise<T>, outcomes: (value: T) => readonly Outcome[] = () => [], isOld?: (key: K, value: T) => Promise<boolean>) => {
    const shown = new Map<string, T>()
    return snapshot<K, T>(async (key) => {
      app.workspaces.get(key.root)
      const value = await read(key)
      shown.set(JSON.stringify(key), value)
      return value
    }, (key, changed) => {
      const id = JSON.stringify(key)
      const stops = [
        forges.watch(key.root, () => shown.has(id) && outcomes(shown.get(id)!).includes('running'), changed),
        app.workspaces.get(key.root).ws.events.on('change', ({ domain }) => {
          if (isOld && shown.has(id) && (domain === 'git' || domain === 'worktrees')) void isOld(key, shown.get(id)!).then((old) => old && changed(), () => {})
        }),
        () => shown.delete(id)
      ]
      return () => stops.forEach((stop) => stop())
    })
  }
  /** Its branch was checked out somewhere, or is not any more. */
  const hasMoved = async ({ cwd }: ForgeKey, { branch, checkout }: PullPage | RunPage): Promise<boolean> => (await folderOf(cwd, branch)) !== checkout

  return {
    call: {
      /** Asks the services again, now. */
      lookAgain: (root: string): void => forges.emit('change', { root }),
      comment: (key: ForgeKey, on: 'pull' | 'issue', body: string): Promise<void> => doing(key, (source, id) => (on === 'pull' ? source.pulls : source.issues)?.comment(id, body)),
      setOpen: (key: ForgeKey, on: 'pull' | 'issue', open: boolean): Promise<void> => doing(key, (source, id) => (on === 'pull' ? source.pulls : source.issues)?.setOpen?.(id, open)),
      markReady: (key: ForgeKey): Promise<void> => doing(key, (source, id) => source.pulls?.markReady?.(id)),
      review: (key: ForgeKey, verb: ReviewVerb, body: string): Promise<void> => doing(key, (source, id) => source.pulls?.review?.(id, verb, body)),
      reply: (key: ForgeKey, thread: string, body: string): Promise<void> => doing(key, (source) => source.pulls?.reply?.(thread, body)),
      resolve: (key: ForgeKey, thread: string, resolved: boolean): Promise<void> => doing(key, (source) => source.pulls?.resolve?.(thread, resolved)),
      react: (key: ForgeKey, comment: number, content: string): Promise<void> => doing(key, (source) => source.pulls?.react?.(comment, content)),
      /** Marks that it stands on top of the pull request `below`. */
      stack: (key: ForgeKey, below: string): Promise<void> => doing(key, (source, id) => source.pulls?.stack?.(id, splitId(below)[1])),
      /** Merges it and all below it, at once; true when they wait in a merge queue now. */
      mergeStack: (key: ForgeKey): Promise<boolean> => doing(key, (source, id) => source.pulls?.mergeStack?.(id)),
      rerun: (key: ForgeKey, failedOnly: boolean): Promise<void> => doing(key, (source, id) => source.runs?.rerun?.(id, failedOnly)),
      cancel: (key: ForgeKey): Promise<void> => doing(key, (source, id) => source.runs?.cancel?.(id)),

      files: (key: ForgeKey): Promise<PullFile[]> => looking(key, (source, id) => source.pulls?.files?.(id)),
      fileDiff: (key: ForgeKey, path: string): Promise<DiffLine[]> => looking(key, (source, id) => source.pulls?.fileDiff?.(id, path)),
      /** The mark is the service's own: the page is not read again for it. */
      setViewed: (key: ForgeKey, path: string, viewed: boolean): Promise<void> => looking(key, (source, id) => source.pulls?.setViewed?.(id, path, viewed)),
      /** The end of a job's log. */
      log: (key: ForgeKey): Promise<string> => looking(key, (source, id) => source.runs?.log(id)),

      /** Gives an agent the open comments of a pull request, or one thread of them; the session that has them. */
      askToAddress: (key: ForgeKey, thread: string | null): Promise<string> => tell(key, 'resolveComments', (source, id) => source.pulls?.commentsBrief?.(id, thread)),
      /** Gives an agent the failed checks of a pull request. */
      askToFixChecks: (key: ForgeKey): Promise<string> => tell(key, 'fixChecks', (source, id) => source.pulls?.checksBrief?.(id)),
      /** Gives an agent a failed run with the end of its log. */
      askToFix: (key: ForgeKey): Promise<string> => tell(key, 'fixChecks', (source, id) => source.runs?.brief?.(id)),

      /** From now on an agent repairs what the checks and the reviewers of a pull request find, or not any more. */
      follow: async (key: ForgeKey, on: boolean): Promise<void> => (on ? userAsked(() => app.follows.start(pullOf(key))) : app.follows.end(pullOf(key))),

      repositoryOf: (root: string, cwd: string): Promise<string> => repositoryOf(app.workspaces.get(root).root, cwd),
      /** What a task for an issue or a pull request starts with. */
      brief: (key: ForgeKey, on: 'pull' | 'issue'): Promise<WorkBrief> => looking(key, (source, id) => (on === 'pull' ? source.pulls : source.issues)?.brief(id)),
      /** Where the issues of a project come from; kept with it. */
      chooseIssues(root: string, id: string): void {
        integrations.setSource(app.workspaces.get(root).root, id)
        chosen.emit('change')
      },
      editIssue: (key: ForgeKey, title: string, body: string): Promise<void> => doing(key, (source, id) => source.issues?.edit?.(id, title, body)),
      updateIssue: (key: ForgeKey, change: IssueChange): Promise<void> => doing(key, (source, id) => source.issues?.update?.(id, change)),
      /** Teams or projects a list is narrowed to, and a new issue goes to. */
      groups: (key: SourceKey): Promise<IssueGroup[]> => userAsked(async () => having((await sourceOf(key)).issues?.groups?.())),
      types: (key: SourceKey, group: string): Promise<string[]> => userAsked(async () => (await (await sourceOf(key)).issues?.types?.(group)) ?? []),
      createIssue: (key: SourceKey, issue: NewIssue): Promise<{ id: string; name: string }> => userAsked(async () => {
        try {
          return await having((await sourceOf(key)).issues?.create?.(issue))
        } finally {
          forges.emit('change', { root: key.root })
        }
      }),

      boards: ({ root, cwd }: RepositoryKey): Promise<BoardName[]> => userAsked(() => (app.workspaces.get(root), boardNames(cwd))),
      /** Puts a card of a board into another column; null: into none. The window has it there already: only when it fails is the board read again. */
      moveCard: ({ root, cwd }: RepositoryKey, { id, field }: Pick<Board, 'id' | 'field'>, card: string, column: string | null): Promise<void> => userAsked(async () => {
        app.workspaces.get(root)
        await moveCard(cwd, id, card, having(field ?? undefined), column)
      })
    },
    live: {
      /** The repositories of a project with their services, and where its issues come from. */
      places: snapshot<string, ForgePlaces>((root) => placesOf(app.workspaces.get(root).root), (root, changed) => {
        const stops = [chosen.on('change', changed), forges.on('change', (event) => event.root === root && changed())]
        return () => stops.forEach((stop) => stop())
      }),
      /** How much GitHub still answers in this hour; null: the project is not there, or `gh` cannot ask. */
      budget: page<{ root: string }, RateLimit | null>(async ({ root }) => {
        const { repositories } = await placesOf(app.workspaces.get(root).root)
        const there = repositories.find(({ service }) => service === 'github')
        return there ? rateLimit(there.cwd).catch(() => null) : null
      }),
      /** What the lists that were read say; no service is asked for it. */
      counts: snapshot<string, Count[]>((root) => counts.of(root), (root, changed) => counts.on('change', (event) => event.root === root && changed())),
      pulls: counts.counting('pulls', page<ListKey, PullRow[]>(async ({ state, ...key }) => having((await sourceOf(key)).pulls).list(state)), ({ state }, { length }) => (state === 'open' ? { n: length, more: false } : null)),
      runs: page<SourceKey, RunRow[]>(async (key) => having((await sourceOf(key)).runs).list(), (rows) => rows.map(({ state }) => state)),
      issues: counts.counting('issues', page<IssueListKey, IssueList>(async (key) => having((await sourceOf(key)).issues).list(key)), ({ filter, search }, { rows, more, filters }) => (!search && (!filter || filter === filters[0]) ? { n: rows.length, more } : null)),
      board: page<RepositoryKey & { id: string }, Board>(({ cwd, id }) => board(cwd, id)),
      pull: page<ForgeKey, PullPage>(async ({ cwd, id }) => {
        const [{ pulls }, own] = await forges.of({ cwd, id })
        const pull = await having(pulls).get(own)
        return { ...pull, can: canOf(pulls!, PULL_ACTS), checkout: await folderOf(cwd, pull.branch) }
      }, ({ checks }) => checks.map(({ state }) => state), hasMoved),
      follow: snapshot<ForgeKey, FollowState>((key) => app.follows.of(pullOf(key)), ({ root }, changed) => app.follows.on('change', (event) => event.root === root && changed())),
      issue: page<ForgeKey, IssuePage>(async ({ cwd, id }) => {
        const [{ issues }, own] = await forges.of({ cwd, id })
        return { ...(await having(issues).get(own)), can: canOf(issues!, ISSUE_ACTS) }
      }),
      run: page<ForgeKey, RunPage>(async ({ cwd, id }) => {
        const [{ runs }, own] = await forges.of({ cwd, id })
        const run = await having(runs).get(own)
        return { ...run, can: canOf(runs!, RUN_ACTS), checkout: await folderOf(cwd, run.branch) }
      }, ({ state, jobs }) => [state, ...jobs.map((job) => job.state)], hasMoved)
    }
  }
}
