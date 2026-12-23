import { GhError } from '../gh'
import { mutate, query } from '../gh/run'
import { at, boolAt, list, listAt, numAt, strAt } from '../gh/shape'
import { t } from '../i18n'

/** GitHub Projects (v2) through `gh`: a project's cards by their Status, and moving one. Needs the `project` scope. */
export interface Project {
  id: string
  number: number
  title: string
  url: string
  owner: string
  closed: boolean
}

export interface StatusOption {
  id: string
  name: string
  color: string
}

export interface StatusField {
  id: string
  name: string
  options: StatusOption[]
}

/** `other`: an item this account may not see. */
export type CardKind = 'issue' | 'pull_request' | 'draft_issue' | 'other'

export interface Card {
  /** The project item, which is what moves. */
  id: string
  kind: CardKind
  title: string
  number: number
  url: string
  /** `owner/repo`; empty for draft issues. */
  repo: string
  state: 'OPEN' | 'CLOSED' | 'MERGED' | ''
  draft_pr: boolean
  /** The id of its Status option. */
  status: string | null
}

export interface Board {
  project: Project
  /** Null: the project has no Status field, so nothing can be moved. */
  field: StatusField | null
  cards: Card[]
  /** There are more cards than were read. */
  more: boolean
}

export interface Column {
  /** Null: no status. */
  status: StatusOption | null
  cards: Card[]
}

export const Board = {
  /** A column per status with its cards, of one repository or all; the cards without a status last, when there are any. */
  columns(board: Board, repo: string | null = null): Column[] {
    const columns: Column[] = (board.field?.options ?? []).map((status) => ({ status, cards: [] }))
    const none: Column = { status: null, cards: [] }
    const byId = new Map(columns.map((c) => [c.status!.id, c]))
    for (const card of board.cards) {
      if (card.kind === 'other' || (repo && card.repo !== repo)) continue
      ;(byId.get(card.status ?? '') ?? none).cards.push(card)
    }
    return none.cards.length || !board.field ? [...columns, none] : columns
  },
  /** The repositories its cards come from. */
  repos: (board: Board): string[] => [...new Set(board.cards.map((c) => c.repo).filter(Boolean))].sort()
}

const PROJECT = 'id number title url closed owner { ... on User { login } ... on Organization { login } }'

/** The projects of the checkout's repository and of the signed-in user, open ones first. */
export async function projects(root: string): Promise<Project[]> {
  const answer = await ask(
    query(
      root,
      `query($owner: String!, $name: String!) {
        viewer { projectsV2(first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PROJECT} } } }
        repository(owner: $owner, name: $name) { projectsV2(first: 50) { nodes { ${PROJECT} } } } }`,
      {}
    )
  )
  const found = ['repository', 'viewer'].flatMap((from) => listAt(answer, `data.${from}.projectsV2.nodes`)).map(readProject)
  const unique = [...new Map(found.map((p) => [p.id, p])).values()].filter((p) => p.id)
  return unique.sort((a, b) => Number(a.closed) - Number(b.closed))
}

const PAGES = 10
const BOARD = `query($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { ${PROJECT}
  field(name: "Status") { ... on ProjectV2SingleSelectField { id name options { id name color } } }
  items(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id type
    fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { optionId } }
    content {
      ... on Issue { title number url state repository { nameWithOwner } }
      ... on PullRequest { title number url state isDraft repository { nameWithOwner } }
      ... on DraftIssue { title } } } } } } }`

/** A project with its cards (the first 1000). */
export async function board(root: string, projectId: string): Promise<Board> {
  const cards: Card[] = []
  let after = ''
  for (let page = 1; ; page++) {
    const node = at(await ask(query(root, BOARD, after ? { id: projectId, after } : { id: projectId })), 'data.node')
    cards.push(...listAt(node, 'items.nodes').map(readCard))
    const more = boolAt(node, 'items.pageInfo.hasNextPage')
    after = strAt(node, 'items.pageInfo.endCursor')
    if (!more || page === PAGES) return { project: readProject(node), field: readField(at(node, 'field')), cards, more }
  }
}

/** Set a card's status; null takes it away. */
export async function moveCard(root: string, projectId: string, itemId: string, fieldId: string, option: string | null): Promise<void> {
  const target = 'projectId: $project, itemId: $item, fieldId: $field'
  const ids = { project: projectId, item: itemId, field: fieldId }
  const set = `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
    updateProjectV2ItemFieldValue(input: { ${target}, value: { singleSelectOptionId: $option } }) { projectV2Item { id } } }`
  const clear = `mutation($project: ID!, $item: ID!, $field: ID!) { clearProjectV2ItemFieldValue(input: { ${target} }) { projectV2Item { id } } }`
  await ask(option === null ? mutate(root, clear, ids) : mutate(root, set, { ...ids, option }))
}

/** A refusal for the missing scope says how to grant it. */
async function ask(answer: Promise<unknown>): Promise<unknown> {
  try {
    return await answer
  } catch (e) {
    if (e instanceof GhError && /INSUFFICIENT_SCOPES|read:project|required scopes/.test(e.message)) throw new GhError('other', t('integrations.gh_project_scope'))
    throw e
  }
}

const KINDS: Record<string, CardKind> = { ISSUE: 'issue', PULL_REQUEST: 'pull_request', DRAFT_ISSUE: 'draft_issue' }

function readProject(raw: unknown): Project {
  return { id: strAt(raw, 'id'), number: numAt(raw, 'number'), title: strAt(raw, 'title'), url: strAt(raw, 'url'), owner: strAt(raw, 'owner.login'), closed: boolAt(raw, 'closed') }
}

function readField(raw: unknown): StatusField | null {
  if (!strAt(raw, 'id')) return null
  const option = (o: unknown): StatusOption => ({ id: strAt(o, 'id'), name: strAt(o, 'name'), color: strAt(o, 'color') })
  return { id: strAt(raw, 'id'), name: strAt(raw, 'name'), options: list(option)(at(raw, 'options')) }
}

function readCard(raw: unknown): Card {
  return {
    id: strAt(raw, 'id'),
    kind: KINDS[strAt(raw, 'type')] ?? 'other',
    title: strAt(raw, 'content.title'),
    number: numAt(raw, 'content.number'),
    url: strAt(raw, 'content.url'),
    repo: strAt(raw, 'content.repository.nameWithOwner'),
    state: strAt(raw, 'content.state') as Card['state'],
    draft_pr: boolAt(raw, 'content.isDraft'),
    status: strAt(raw, 'fieldValueByName.optionId') || null
  }
}
