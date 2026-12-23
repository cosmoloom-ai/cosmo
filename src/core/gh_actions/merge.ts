import { gh, mutate, parseJson, query } from '../gh/run'
import { at, boolAt, strAt } from '../gh/shape'

export type Method = 'squash' | 'merge' | 'rebase'

const METHOD_KEYS: Record<Method, string> = { squash: 'pr.squash', merge: 'pr.merge_commit', rebase: 'pr.rebase' }

/** `key`: the locale key of "Squash and merge" / "Create merge commit" / "Rebase and merge". */
export const Method = { key: (method: Method): string => METHOD_KEYS[method] }

/** What the pull request's merge control may offer. */
export interface MergeOptions {
  /** The pull request's node id (for mutations). */
  id: string
  /** Methods the repository allows, its default first. */
  methods: Method[]
  auto_merge_allowed: boolean
  /** Auto-merge is on for this pull request. */
  auto_merge: boolean
  /** The base branch uses a merge queue ("Merge when ready"). */
  merge_queue: boolean
  in_queue: boolean
  state: string
  is_draft: boolean
  /** `MERGEABLE`, `CONFLICTING`, `UNKNOWN`. */
  mergeable: string
  /** `CLEAN`, `BLOCKED`, `BEHIND`, `DIRTY`, `UNSTABLE`, `HAS_HOOKS`, `DRAFT`… */
  merge_state: string
}

const ready = (of: MergeOptions): boolean => MergeOptions.open(of) && !of.is_draft && of.mergeable !== 'CONFLICTING'

export const MergeOptions = {
  open: (of: MergeOptions): boolean => of.state === 'OPEN',
  canMerge: (of: MergeOptions): boolean => ready(of) && of.methods.length > 0,
  /** Whether auto-merge (or the merge queue) can be offered: GitHub refuses to wait where nothing is left to wait for. */
  canAutoMerge: (of: MergeOptions): boolean =>
    ready(of) && !['DIRTY', 'UNSTABLE'].includes(of.merge_state) && (of.merge_queue || (of.auto_merge_allowed && of.merge_state !== 'CLEAN'))
}

const MERGE_QUERY = `query($owner:String!,$name:String!,$number:Int!,$base:String!){repository(owner:$owner,name:$name){
autoMergeAllowed mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod mergeQueue(branch:$base){id}
pullRequest(number:$number){id state isDraft mergeable mergeStateStatus isInMergeQueue autoMergeRequest{mergeMethod}}}}`

export const mergeOptions = async (cwd: string, number: number, base: string): Promise<MergeOptions> => parseMergeOptions(await query(cwd, MERGE_QUERY, { number, base }))

const ALLOWED: [flag: string, method: Method][] = [
  ['squashMergeAllowed', 'squash'],
  ['mergeCommitAllowed', 'merge'],
  ['rebaseMergeAllowed', 'rebase']
]

export function parseMergeOptions(answer: unknown): MergeOptions {
  const repository = at(answer, 'data.repository')
  const first = strAt(repository, 'viewerDefaultMergeMethod').toLowerCase()
  const allowed = ALLOWED.filter(([flag]) => boolAt(repository, flag)).map(([, method]) => method)
  return {
    id: strAt(repository, 'pullRequest.id'),
    methods: [...allowed.filter((method) => method === first), ...allowed.filter((method) => method !== first)],
    auto_merge_allowed: boolAt(repository, 'autoMergeAllowed'),
    auto_merge: !!at(repository, 'pullRequest.autoMergeRequest'),
    merge_queue: !!at(repository, 'mergeQueue'),
    in_queue: boolAt(repository, 'pullRequest.isInMergeQueue'),
    state: strAt(repository, 'pullRequest.state'),
    is_draft: boolAt(repository, 'pullRequest.isDraft'),
    mergeable: strAt(repository, 'pullRequest.mergeable'),
    merge_state: strAt(repository, 'pullRequest.mergeStateStatus')
  }
}

/** Merge now; on a base with a merge queue, `gh` adds the pull request to the queue. */
export async function merge(cwd: string, number: number, method: Method): Promise<void> {
  await gh(cwd, ['pr', 'merge', String(number), `--${method}`])
}

/** Merge as soon as its requirements are met (through the merge queue, where there is one). */
export async function enableAutoMerge(cwd: string, number: number, method: Method): Promise<void> {
  await gh(cwd, ['pr', 'merge', String(number), '--auto', `--${method}`])
}

export async function disableAutoMerge(cwd: string, number: number): Promise<void> {
  await gh(cwd, ['pr', 'merge', String(number), '--disable-auto'])
}

/** Take a pull request (its node id) out of the merge queue it waits in. */
export const leaveQueue = (cwd: string, id: string): Promise<unknown> => mutate(cwd, 'mutation($id:ID!){dequeuePullRequest(input:{id:$id}){clientMutationId}}', { id })

/** Merge a stack through `number` (it and every pull request below it, atomically), or queue it when the base has a merge queue. */
export async function mergeStack(cwd: string, number: number, method: Method, queue: boolean): Promise<string> {
  const how = queue ? ['-f', 'merge_action=merge_queue'] : ['-f', 'merge_action=direct_merge', '-f', `merge_method=${method}`]
  return strAt(parseJson(await gh(cwd, ['api', '-X', 'PUT', `repos/{owner}/{repo}/pulls/${number}/merge-async`, ...how])), 'status')
}
