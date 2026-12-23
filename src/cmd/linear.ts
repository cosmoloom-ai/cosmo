import * as connections from '../core/integrations/connections'
import * as linear from '../core/integrations/linear'
import { Group, Issue, ME, type IssueChange, type IssueDetail, type Issues } from '../core/integrations/service'
import * as workItems from '../core/work_items'
import { choice, Usage } from './command'
import { pad, type Context, type Words } from './context'

export async function connect(c: Context): Promise<void> {
  const secret = (await c.io.stdin()).trim()
  if (!secret) throw new Error('pipe the token on stdin: printf %s "$LINEAR_API_KEY" | cosmo linear connect')
  const { account } = await connections.connect({ conn: connections.Connection.default('linear'), secret })
  c.answer({ connected: true, account }, () => c.say(`Connected to Linear as ${account}.`))
}

async function client(): Promise<Required<Issues>> {
  const service = linear.open(await connections.credential(connections.connections('linear')[0]))
  return service.issues as Required<Issues>
}

async function team(issues: Required<Issues>, name: string | null): Promise<Group> {
  if (name === null) throw new Usage()
  const groups = await issues.groups()
  const found = Group.find(groups, name)
  if (!found) throw new Error(`no team ${name}; teams: ${groups.map((g) => g.key).join(', ')}`)
  return found
}

/** The issue named by a word, or the one linked to this worktree (`--current`). */
function identifier(c: Context, a: Words & { current: boolean }): string {
  if (a.current) {
    const link = workItems.list(c.store, process.cwd()).find((item) => item.source === 'linear')
    if (!link) throw new Error('no Linear issue is linked to this worktree; pass an issue id like ENG-123')
    return link.key
  }
  const [word] = a.words
  if (word === undefined) throw new Usage()
  const id = linear.parseIdentifier(word)
  if (id === null) throw new Error(`not a Linear issue id: ${word}`)
  return id
}

const json = (issue: Issue): object => ({
  id: issue.id,
  identifier: issue.identifier,
  title: issue.title,
  url: issue.url,
  branchName: issue.branch || null,
  priority: Number(issue.priority?.id ?? 0),
  updatedAt: issue.updated,
  state: issue.state,
  team: issue.group,
  project: issue.project ? { name: issue.project } : null,
  assignee: issue.assignee && person(issue.assignee),
  labels: issue.labels.map((name) => ({ name }))
})

const person = ({ id, name }: { id: string; name: string }): object => ({ id, displayName: name })

function print(c: Context, issue: Issue): void {
  const notes = [issue.state.name, issue.priority?.name, issue.assignee?.name].filter(Boolean)
  c.say(`${pad(issue.identifier, 10)} ${issue.title}  [${notes.join(', ')}]`)
}

export async function list(c: Context, a: { filter: string | null; team: string | null; limit: number | null }): Promise<void> {
  const filter = choice('--filter', a.filter ?? 'assigned', ['assigned', 'created', 'open', 'completed'])
  const issues = await client()
  const group = a.team === null ? null : (await team(issues, a.team)).id
  const page = await issues.list(filter, { group, limit: a.limit ?? 25 })
  c.answer({ issues: page.issues.map(json), next: page.next }, () => {
    if (page.issues.length === 0) c.say('No issues.')
    for (const issue of page.issues) print(c, issue)
  })
}

export async function search(c: Context, a: Words & { limit: number | null }): Promise<void> {
  const { issues } = await (await client()).search(a.words.join(' '), a.limit ?? 25)
  c.answer({ issues: issues.map(json) }, () => issues.forEach((issue) => print(c, issue)))
}

const read = async (c: Context, a: Words & { current: boolean }): Promise<IssueDetail> => {
  const id = identifier(c, a)
  return (await client()).get(id)
}

export async function show(c: Context, a: Words & { current: boolean }): Promise<void> {
  const { issue, body, notes } = await read(c, a)
  const branch = Issue.branchName(issue)
  const comments = notes.map((n) => ({ body: n.body, createdAt: n.created, user: n.author ? { displayName: n.author } : null }))
  c.answer({ issue: json(issue), description: body, comments, branch }, () => {
    c.say(`${issue.identifier} ${issue.title}\n${issue.url}`)
    c.say(`Status: ${issue.state.name}  Priority: ${issue.priority?.name ?? 'No priority'}  Assignee: ${issue.assignee?.name || '—'}`)
    c.say(`Branch: ${branch}`)
    if (body.trim()) c.say(`\n${body.trim()}`)
    for (const note of notes) c.say(`\n— ${note.author} (${note.created})\n${note.body.trim()}`)
  })
}

export async function branch(c: Context, a: Words & { current: boolean }): Promise<void> {
  c.say(Issue.branchName((await read(c, a)).issue))
}

export async function teams(c: Context): Promise<void> {
  const all = await (await client()).groups()
  c.answer({ teams: all }, () => all.forEach((t) => c.say(`${pad(t.key, 8)} ${t.name}`)))
}

export async function states(c: Context, a: { team: string | null }): Promise<void> {
  const issues = await client()
  const { states } = await issues.choices((await team(issues, a.team)).id)
  c.answer({ states }, () => states.forEach((s) => c.say(`${pad(s.name, 20)} ${s.phase}`)))
}

export async function members(c: Context, a: { team: string | null }): Promise<void> {
  const issues = await client()
  const { assignees } = await issues.choices((await team(issues, a.team)).id)
  c.answer({ members: assignees.map(person) }, () => assignees.forEach((m) => c.say(m.name)))
}

type Target = Words & { current: boolean }

/** Changes the issue, and shows what it is then. */
async function update(c: Context, a: Target, change: (detail: IssueDetail) => IssueChange): Promise<void> {
  const id = identifier(c, a)
  const issues = await client()
  const detail = await issues.get(id)
  await issues.update(detail.issue.id, change(detail))
  const { issue } = await issues.get(id)
  c.answer({ ok: true, issue: json(issue) }, () => print(c, issue))
}

/** The id of the choice called `name`. */
function named(what: string, choices: { id: string; name: string }[], name: string): string {
  const found = choices.find((it) => it.name.toLowerCase() === name.toLowerCase() || it.id === name)
  if (!found) throw new Error(`no ${what} named ${name}; there are: ${choices.map((it) => it.name).join(', ')}`)
  return found.id
}

export async function setStatus(c: Context, a: Target & { to: string | null }): Promise<void> {
  const { to } = a
  if (to === null) throw new Usage()
  await update(c, a, ({ states }) => ({ state: named('state', states, to) }))
}

export async function assign(c: Context, a: Target & { me: boolean; none: boolean; user: string | null }): Promise<void> {
  const { user } = a
  if (!a.me && !a.none && user === null) throw new Usage()
  await update(c, a, ({ assignees }) => ({ assignee: a.none ? null : a.me ? ME : named('team member', assignees, user!) }))
}

function priorityOf(flag: string, text: string): string {
  const priority = linear.parsePriority(text)
  if (priority === null) throw new Usage(`${flag} takes urgent, high, medium, low or none`)
  return priority
}

export async function setPriority(c: Context, a: Target & { to: string | null }): Promise<void> {
  const priority = priorityOf('--to', a.to ?? '')
  await update(c, a, () => ({ priority }))
}

export async function comment(c: Context, a: Target & { body: string | null }): Promise<void> {
  if (!a.body?.trim()) throw new Usage()
  const { issue } = await read(c, a)
  await (await client()).comment(issue.id, a.body)
  c.answer({ ok: true, issue: issue.identifier }, () => c.say(`Commented on ${issue.identifier}.`))
}

interface Create {
  team: string | null
  title: string | null
  description: string | null
  priority: string | null
}

export async function create(c: Context, a: Create): Promise<void> {
  if (!a.title?.trim()) throw new Usage()
  const priority = a.priority === null ? undefined : priorityOf('--priority', a.priority)
  const issues = await client()
  const group = (await team(issues, a.team)).id
  const { identifier, url } = await issues.create({ group, title: a.title, body: a.description ?? '', priority })
  c.answer({ issue: { identifier, title: a.title, url } }, () => c.say(`Created ${identifier} ${a.title}\n${url}`))
}
