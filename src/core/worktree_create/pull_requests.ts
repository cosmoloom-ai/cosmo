import { commitFact } from '../commit_facts'
import { linesOf, readBounded } from '../git'
import { NET_LIMIT, run } from '../git_ops'
import { PullDetail } from '../gh'
import { boolAt, numAt, strAt } from '../gh/shape'
import { ghJson } from '../gh/run'
import { logDebug } from '../store'
import { Emitter } from '../util/emitter'
import { reason } from '../util/paths'
import { findBranch } from '../worktrees'
import { moveRefs } from './move_refs'

// ---- the pull request on a worktree's card ----

/** A branch's open pull request, as its worktree's card shows it. */
export interface CardPr {
  number: number
  url: string
  /** Checks that failed, and that still run. */
  failed: number
  pending: number
  draft: boolean
  /** GitHub's verdict (`APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`); empty when there is none. */
  review: string
}

/** The branch Cosmo makes for a fork's pull request: the fork's own branch name (often `main`) may be taken here. */
const forkBranch = (number: number): string => `pr-${number}`

const lastCards = new Map<string, Map<string, CardPr>>()
/** Tells how many pull requests a repository has open, whenever they were read for the cards. */
export const openPulls = new Emitter<{ read: { root: string; n: number } }>()

/** The repository's open pull requests by their local branch. While GitHub cannot be asked, those it told last; else none. */
export async function cardPrs(root: string): Promise<Map<string, CardPr>> {
  const fields = 'number,url,headRefName,isCrossRepository,statusCheckRollup,isDraft,reviewDecision'
  try {
    const list = await ghJson(root, ['pr', 'list', '--state', 'open', '--limit', '100', '--json', fields])
    const cards = readCardPrs(list)
    openPulls.emit('read', { root, n: Array.isArray(list) ? list.length : 0 })
    lastCards.set(root, cards)
    return cards
  } catch (e) {
    logDebug(`no pull requests of ${root}: ${reason(e)}`)
    return lastCards.get(root) ?? new Map()
  }
}

export function readCardPrs(list: unknown): Map<string, CardPr> {
  const cards = (Array.isArray(list) ? list : []).map((raw): [string, CardPr] => {
    const pr = PullDetail.from(raw)
    const [, failed, pending] = PullDetail.checkCounts(pr)
    const branch = boolAt(raw, 'isCrossRepository') ? forkBranch(pr.number) : pr.head_ref_name
    return [branch, { number: pr.number, url: pr.url, failed, pending, draft: pr.is_draft, review: pr.review_decision }]
  })
  return new Map(cards)
}

/** `#123`, `123` or a pull request's URL → 123. */
export function parsePrRef(text: string): number | null {
  const digits = /^#?(\d+)$/.exec(text.trim())?.[1] ?? /\/pull\/(\d+)(?:[/?#]|$)/.exec(text.trim())?.[1]
  return Number(digits) || null
}

// ---- checking one out ----

export interface FetchedPr {
  branch: string
  title: string
  /** The branch was made now. */
  created: boolean
}

/**
 * Fetch pull request `number` and bring its local branch to its head: the head branch of one from this repository (which then follows
 * the remote's), `pr-<number>` for one from a fork. A branch with commits of its own is left as it is.
 */
export async function fetchPr(root: string, number: number, signal: AbortSignal): Promise<FetchedPr> {
  const pr = await ghJson(root, ['pr', 'view', String(number), '--json', 'number,title,headRefName,isCrossRepository,url'], { signal }).catch((e: unknown) => {
    throw new Error(`gh pr view ${number}: ${reason(e)}`, { cause: e })
  })
  const [name, title] = [strAt(pr, 'headRefName'), strAt(pr, 'title')]
  if (numAt(pr, 'number') !== number || !name) throw new Error(`pull request #${number} not found`)
  const isFork = boolAt(pr, 'isCrossRepository')
  const branch = isFork ? forkBranch(number) : name
  // Work goes on there.
  if (await findBranch(root, branch)) return { branch, title, created: false }

  const remote = await remoteOf(root, strAt(pr, 'url'))
  const fetched = isFork ? `refs/cosmo/pull/${number}` : `refs/remotes/${remote}/${name}`
  const spec = `+${isFork ? `refs/pull/${number}/head` : `refs/heads/${name}`}:${fetched}`
  await run(root, ['fetch', '--quiet', '--end-of-options', remote, spec], { limit: NET_LIMIT, brief: true, signal })
  const [local, head] = await commitsOf(root, [`refs/heads/${branch}`, fetched])
  if (!head) throw new Error(`pull request #${number} not found`)

  const moves = isFork ? [`delete ${fetched}`] : []
  if (!local) moves.push(`create refs/heads/${branch} ${head}`)
  else if (local !== head) {
    if (await isAncestor(root, local, head)) moves.push(`update refs/heads/${branch} ${head} ${local}`)
    else if (isFork) throw new Error(notOnPr(branch, number))
  }
  if (moves.length) await moveRefs(root, `cosmo: ${branch} to pull request #${number}'s head`, moves)
  if (!local && !isFork) await run(root, ['branch', `--set-upstream-to=${remote}/${name}`, branch])
  return { branch, title, created: !local }
}

const notOnPr = (branch: string, number: number): string =>
  `the local branch ${branch} has commits that are not on pull request #${number} (local work, or the pull request was force-pushed); ` +
  `rename or delete ${branch} to check out the pull request as it is now`

const isAncestor = (root: string, commit: string, of: string): Promise<boolean> =>
  commitFact(root, 'merge-base', '--is-ancestor', commit, of).then(() => true, () => false)

async function commitsOf(root: string, refs: string[]): Promise<(string | undefined)[]> {
  const out = await readBounded(root, ['for-each-ref', '--format=%(refname) %(objectname)', ...refs])
  const commits = new Map(linesOf(out).map((line) => line.split(' ') as [string, string]))
  return refs.map((ref) => commits.get(ref))
}

/** The remote of the repository a pull request is in: in a clone of a fork that is not `origin`. */
async function remoteOf(root: string, url: string): Promise<string> {
  const urls = linesOf(await readBounded(root, ['config', '--get-regexp', String.raw`^remote\..*\.url$`]).catch(() => ''))
  const remotes = urls.map((line) => /^remote\.(.*)\.url (.*)$/.exec(line)).filter((m) => m !== null)
  const wanted = repoIn(url.replace(/\/pull\/\d+$/, ''))
  return remotes.find(([, , at]) => repoIn(at!) === wanted)?.[1] ?? 'origin'
}

/** `owner/repo` of a remote's URL. */
const repoIn = (url: string): string | undefined => /[/:]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url)?.[1]?.toLowerCase()
