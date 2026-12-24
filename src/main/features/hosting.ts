import { createPr } from '../../core/gh'
import { disableAutoMerge, enableAutoMerge, leaveQueue, markReady, merge, type Method, mergeOptions, MergeOptions, openPrForHead, registerStack } from '../../core/gh_actions'
import { refs, userAsked } from '../../core/git'
import { BranchState, commitsSince, normalizeBaseRef, parsePrFields, prFieldsPrompt, prTemplate, publish, push, seed } from '../../core/source_control'
import type { MergeChoice, NewPull, PullForm } from '../../shared/hosting'
import type { Checkout } from '../../shared/review'
import type { App } from '../app'
import { draft } from '../git/drafts'
import { github } from '../git/github'
import { tellAgent } from '../git/tell'
import { text, why } from '../text'

/** Pull requests of the branches on this computer: opening, merging, getting their checks to pass. */
export const hostingFeature = (app: App) => {
  const { git: repo } = app
  const topOf = ({ root, cwd }: Checkout): string => (app.workspaces.get(root), repo.checkouts.top(cwd))
  /** What the user asked for on the host; what is known of the branch is asked again after it. */
  const doing = <T>(at: Checkout, job: readonly unknown[], work: (top: string) => Promise<T>): Promise<T> => {
    const top = topOf(at)
    return repo.once([top, ...job], () => repo.inTurn(`${top} pull`, () => userAsked(async () => {
      try {
        return await work(top)
      } finally {
        repo.checkouts.changed(at.cwd)
        repo.forges.emit('change', { root: at.root })
        const { state } = await repo.changes.fresh(at)
        if (state.branch !== null) await repo.pulls.refresh(at.root, top, state.branch)
      }
    })))
  }

  return {
    call: {
      /** What the form for a new pull request starts with. */
      form: (at: Checkout): Promise<PullForm> => userAsked(async () => {
        const top = topOf(at)
        const { state } = await repo.changes.fresh(at)
        const base = BranchState.baseBranch(state)
        if (state.branch === null || base === null || state.base === null) throw new Error(text('git.no_base'))
        const [commits, template, { branches, remotes }] = await Promise.all([commitsSince(top, state.base), prTemplate(top), refs(top)])
        const [title, body] = seed(state.branch, commits)
        const bases = [...new Set([base, ...remotes.map(({ name }) => normalizeBaseRef(name)), ...branches.map(({ name }) => name)])].filter((name) => name !== state.branch)
        return { branch: state.branch, base, bases, title, body: template ?? body, draft: false, first: { commit: state.changes, push: !state.upstream || state.upstream.ahead > 0 }, below: null }
      }),
      /** What another base changes in the form: the open pull request of that branch, for one into it stands on top of it, and the words from the commits since it. */
      onBase: (at: Checkout, base: string): Promise<Pick<PullForm, 'below' | 'title' | 'body'>> => userAsked(async () => {
        const top = topOf(at)
        const { state } = await repo.changes.fresh(at)
        const isUsual = base === BranchState.baseBranch(state) && state.base !== null
        const since = isUsual ? commitsSince(top, state.base!) : commitsSince(top, `${state.remote ?? 'origin'}/${base}`).catch(() => commitsSince(top, base))
        const [commits, template, found] = await Promise.all([since, prTemplate(top), isUsual ? null : openPrForHead(top, base).catch(() => null)])
        const [title, body] = seed(state.branch ?? '', commits)
        return { below: found && { number: found[0], title: found[1] }, title, body: template ?? body }
      }),
      /** Title and text written by an agent, from the commits and the diff. */
      write: async (at: Checkout, now: NewPull): Promise<NewPull> => {
        const top = topOf(at)
        const { state } = await userAsked(() => repo.changes.fresh(at))
        const isDefault = now.base === BranchState.baseBranch(state)
        const base = isDefault && state.base ? state.base : now.base
        return parsePrFields(await draft(app.settings, at.root, top, 'pullRequest', await prFieldsPrompt(top, base, now)), now)
      },
      /** Opens it, after pushing what is not on the remote yet, and stacks it above the pull request `below`. `unstacked`: why that did not work; it is open all the same. */
      open: (at: Checkout, { title, body, base, draft: isDraft }: NewPull, below: number | null): Promise<{ number: number; url: string; unstacked: string | null }> => doing(at, ['open', title, body, base, isDraft, below], async (top) => {
        const { state } = await repo.changes.fresh(at)
        if (state.branch === null || state.remote === null) throw new Error(text('git.nowhere_to_publish'))
        if (!state.upstream) await publish(top, state.remote, state.branch)
        else if (state.upstream.ahead > 0) await push(top)
        const [number, url] = await createPr(top, { base, head: state.branch, title, body, draft: isDraft })
        const unstacked = below === null ? null : await registerStack(top, below, number).then(() => null, why)
        return { number, url, unstacked }
      }),
      mergeChoice: (at: Checkout, number: number, base: string): Promise<MergeChoice> => userAsked(async () => {
        const options = await mergeOptions(topOf(at), number, base)
        return { methods: options.methods, can: MergeOptions.canMerge(options), auto: MergeOptions.canAutoMerge(options), waiting: options.auto_merge || options.in_queue, queue: options.merge_queue }
      }),
      /** `auto`: as soon as its checks pass. */
      merge: (at: Checkout, number: number, method: Method, auto: boolean): Promise<void> =>
        doing(at, ['merge', number, method, auto], (top) => (auto ? enableAutoMerge(top, number, method) : merge(top, number, method))),
      markReady: (at: Checkout, number: number): Promise<void> => doing(at, ['ready', number], (top) => markReady(top, number)),
      stopWaiting: (at: Checkout, number: number, base: string): Promise<void> => doing(at, ['stop waiting', number], async (top) => {
        const { in_queue, id } = await mergeOptions(top, number, base)
        await (in_queue ? leaveQueue(top, id) : disableAutoMerge(top, number))
      }),
      /** Gives an agent the failed checks with their logs; the session that has them. */
      askToFixChecks: async (at: Checkout, run: string | null, number: number): Promise<string> => {
        const top = topOf(at)
        const { prompt } = await userAsked(() => github(top).pulls!.checksBrief!(String(number)))
        return tellAgent(repo, { ...at, run, title: text('pr.fix_checks_title', { n: number }), action: 'fixChecks', prompt: prompt(top) })
      }
    }
  }
}
