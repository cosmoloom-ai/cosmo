import { gh, GhError, parseLines } from '../gh/run'
import { numAt, strAt } from '../gh/shape'
import { REACTIONS } from './reactions'

/** One entry of an issue's or pull request's Activity: a comment or an event. */
export interface TimelineItem {
  /** `commented`, `closed`, `reopened`, `labeled`, `assigned`, `cross-referenced`, `renamed`, `reviewed`, `committed`… */
  event: string
  actor: string
  created_at: string
  /** The comment's text, or what the event did ("bug", "#12 Fix x", "old → new"). */
  detail: string
  /** A comment's id (to react to it). */
  comment_id: number | null
}

/** Comments and events, oldest first. */
export async function timeline(cwd: string, number: number): Promise<TimelineItem[]> {
  const endpoint = `repos/{owner}/{repo}/issues/${number}/timeline?per_page=100`
  return parseTimeline(parseLines(await gh(cwd, ['api', '--paginate', '--jq', '.[]', '-H', 'Accept: application/vnd.github+json', endpoint])))
}

const NOISE = new Set(['', 'subscribed', 'unsubscribed', 'mentioned', 'head_ref_force_pushed', 'comment_deleted'])

const DETAILS: Record<string, (event: unknown) => string> = {
  commented: (e) => strAt(e, 'body'),
  reviewed: (e) => strAt(e, 'body'),
  labeled: (e) => strAt(e, 'label.name'),
  unlabeled: (e) => strAt(e, 'label.name'),
  assigned: (e) => strAt(e, 'assignee.login'),
  unassigned: (e) => strAt(e, 'assignee.login'),
  renamed: (e) => `${strAt(e, 'rename.from')} → ${strAt(e, 'rename.to')}`,
  'cross-referenced': (e) => (numAt(e, 'source.issue.number') ? `#${numAt(e, 'source.issue.number')} ${strAt(e, 'source.issue.title')}` : ''),
  committed: (e) => strAt(e, 'message').split('\n', 1)[0]!,
  milestoned: (e) => strAt(e, 'milestone.title'),
  demilestoned: (e) => strAt(e, 'milestone.title'),
  moved_columns_in_project: (e) => strAt(e, 'project_card.column_name'),
  added_to_project: (e) => strAt(e, 'project_card.column_name'),
  review_requested: (e) => strAt(e, 'requested_reviewer.login') || strAt(e, 'requested_team.name')
}

const firstOf = (event: unknown, ...paths: string[]): string => paths.map((path) => strAt(event, path)).find(Boolean) ?? ''

export function parseTimeline(events: unknown[]): TimelineItem[] {
  return events
    .filter((raw) => !NOISE.has(strAt(raw, 'event')))
    .map((raw) => {
      const event = strAt(raw, 'event')
      return {
        event,
        actor: firstOf(raw, 'actor.login', 'user.login', 'author.name') || 'ghost',
        created_at: firstOf(raw, 'created_at', 'submitted_at', 'author.date'),
        detail: DETAILS[event]?.(raw) ?? '',
        comment_id: (event === 'commented' && numAt(raw, 'id')) || null
      }
    })
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))
}

/** React to a conversation comment. */
export async function react(cwd: string, commentId: number, content: string): Promise<void> {
  if (!REACTIONS.some(([known]) => known === content)) throw new GhError('other', `unknown reaction ${content}`)
  await gh(cwd, ['api', '-X', 'POST', `repos/{owner}/{repo}/issues/comments/${commentId}/reactions`, '-f', `content=${content}`])
}
