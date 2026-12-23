import { openPull } from '../gh/create'
import { gh, GhError, parseJson, query } from '../gh/run'
import { at, boolAt, listAt, numAt, strAt } from '../gh/shape'
import { t } from '../i18n'

/** A stack of pull requests as GitHub registers it, bottom layer first. */
export interface Stack {
  number: number
  size: number
  base: string
  layers: Layer[]
}

export interface Layer {
  position: number
  number: number
  title: string
  url: string
  state: string
  is_draft: boolean
  mergeable: string
  review: string
  /** All its checks together: `SUCCESS`, `FAILURE`, `PENDING`… */
  checks: string
}

export const Stack = {
  /** The layers up to and including `number` (what "Merge through #N" covers). */
  through: (stack: Stack, number: number): number[] => stack.layers.slice(0, stack.layers.findIndex((l) => l.number === number) + 1).map((l) => l.number)
}

const STACK_QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){stack{number size baseRefName
entries(first:100){nodes{position pullRequest{number title url state isDraft mergeable reviewDecision statusCheckRollup{state}}}}}}}}`

/** The stack a pull request is in, if GitHub registered one. */
export async function stack(cwd: string, number: number): Promise<Stack | null> {
  try {
    return parseStack(await query(cwd, STACK_QUERY, { number }))
  } catch (error) {
    // Hosts without stacks answer with a schema error.
    if (error instanceof GhError && /stack/i.test(error.value)) return null
    throw error
  }
}

export function parseStack(answer: unknown): Stack | null {
  const found = at(answer, 'data.repository.pullRequest.stack')
  if (!found) return null
  const layers = listAt(found, 'entries.nodes')
    .filter((entry) => at(entry, 'pullRequest'))
    .map((entry) => ({
      position: numAt(entry, 'position'),
      number: numAt(entry, 'pullRequest.number'),
      title: strAt(entry, 'pullRequest.title'),
      url: strAt(entry, 'pullRequest.url'),
      state: strAt(entry, 'pullRequest.state'),
      is_draft: boolAt(entry, 'pullRequest.isDraft'),
      mergeable: strAt(entry, 'pullRequest.mergeable'),
      review: strAt(entry, 'pullRequest.reviewDecision'),
      checks: strAt(entry, 'pullRequest.statusCheckRollup.state')
    }))
    .sort((a, b) => a.position - b.position)
  return { number: numAt(found, 'number'), size: numAt(found, 'size'), base: strAt(found, 'baseRefName'), layers }
}

/** The open pull request whose head is `branch` (what a new one can stack on): its number and title. */
export async function openPrForHead(cwd: string, branch: string): Promise<[number: number, title: string] | null> {
  const open = await openPull(cwd, branch)
  return open && [open.number, open.title]
}

/** The stacks `parent` belongs to, each with its pull requests bottom-up. */
export const parseStacks = (answer: unknown): { number: number; open: boolean; pulls: number[] }[] =>
  (Array.isArray(answer) ? answer : [])
    .filter((raw) => numAt(raw, 'number') > 0)
    .map((raw) => ({ number: numAt(raw, 'number'), open: boolAt(raw, 'open'), pulls: listAt(raw, 'pull_requests').map((pull) => numAt(pull, 'number')).filter((n) => n > 0) }))

/** Where `current` goes to sit above `parent`: on top of the parent's open stack, or in a new one of the two. */
function placeAbove(parent: number, current: number, stacks: ReturnType<typeof parseStacks>): { endpoint: string; pulls: number[] } {
  if (stacks.length > 1) throw new GhError('other', t('pr.stack_many'))
  const [existing] = stacks
  if (!existing) return { endpoint: 'repos/{owner}/{repo}/stacks', pulls: [parent, current] }
  if (!existing.open) throw new GhError('other', t('pr.stack_closed'))
  if (existing.pulls.at(-1) !== parent) throw new GhError('other', t('pr.stack_not_top'))
  return { endpoint: `repos/{owner}/{repo}/stacks/${existing.number}/add`, pulls: [current] }
}

/** Stack `current` above `parent`; returns the stack's number. */
export async function registerStack(cwd: string, parent: number, current: number): Promise<number> {
  const stacks = parseStacks(parseJson(await gh(cwd, ['api', `repos/{owner}/{repo}/stacks?pull_request=${parent}`])))
  const { endpoint, pulls } = placeAbove(parent, current, stacks)
  const number = numAt(parseJson(await gh(cwd, ['api', '-X', 'POST', endpoint, ...pulls.flatMap((pull) => ['-F', `pull_requests[]=${pull}`])])), 'number')
  if (!number) throw new GhError('other', 'GitHub returned an invalid stack response.')
  return number
}
