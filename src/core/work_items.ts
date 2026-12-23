/**
 * Work linked to a workspace: pull and merge requests (listed under Reviews), issues and tickets (under Issues & tasks), each stored
 * by URL with its native key (`owner/repo#12`, `group/proj!7`, `ENG-42`). Also the issue command: the prompt template of a task that
 * starts from a linked issue.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Store } from './store'
import { fields, oneOf, str } from './util/fields'
import { removeWhere } from './util/lists'
import { WorktreeLists } from './worktree_lists'
import { parse as parseYaml } from './yaml_lite'

const GROUPS = ['review', 'issue'] as const
const SOURCES = ['git_hub', 'git_lab', 'linear', 'jira', 'other'] as const

/** The section a link is listed in. */
export type Group = (typeof GROUPS)[number]
/** The service a link belongs to. */
export type Source = (typeof SOURCES)[number]

export interface Reference {
  url: string
  source: Source
  group: Group
  /** The service's own name for it; empty for unknown services. */
  key: string
}

export const Reference = {
  from(raw: unknown): Reference {
    const f = fields(raw)
    return { url: str(f.url), source: oneOf(f.source, SOURCES, 'other'), group: oneOf(f.group, GROUPS, 'issue'), key: str(f.key, '') }
  }
}

interface Url {
  host: string
  segments: string[]
  query: string
}

function split(url: string): Url | null {
  const [, host, tail] = /^https?:\/\/([^/\s?#]+)(.*)$/is.exec(url) ?? []
  if (!host) return null
  const [place, query = ''] = tail!.split(/[?#](.*)/s)
  return { host: host.toLowerCase(), segments: place!.split('/').filter(Boolean), query }
}

type Recognised = Omit<Reference, 'url'>

const isNumber = (text: string | undefined): boolean => /^\d+$/.test(text ?? '')

const after = (url: Url, word: string): string | undefined => {
  const at = url.segments.indexOf(word)
  return at < 0 ? undefined : url.segments[at + 1]
}

/** `owner/repo/pull/N` and `owner/repo/issues/N` (GitHub and its Enterprise hosts). */
function forgeItem(url: Url): Recognised | null {
  const [owner, repo, kind, n] = url.segments
  if (!isNumber(n) || url.segments.includes('-') || (kind !== 'pull' && kind !== 'issues')) return null
  return { source: url.host.includes('gitlab') ? 'git_lab' : 'git_hub', group: kind === 'pull' ? 'review' : 'issue', key: `${owner}/${repo}#${n}` }
}

/** `group/…/project/-/merge_requests/N`, `…/-/issues/N`, `…/-/work_items/N`. */
function gitlabItem(url: Url): Recognised | null {
  const dash = url.segments.indexOf('-')
  const [kind, n] = url.segments.slice(dash + 1)
  if (dash < 0 || !isNumber(n)) return null
  const project = url.segments.slice(0, dash).join('/')
  if (kind === 'merge_requests') return { source: 'git_lab', group: 'review', key: `${project}!${n}` }
  return kind === 'issues' || kind === 'work_items' ? { source: 'git_lab', group: 'issue', key: `${project}#${n}` } : null
}

/** `owner/repo/pull-requests/N` (Bitbucket), `owner/repo/pulls/N` (Gitea and Forgejo), `…/_git/repo/pullrequest/N` (Azure DevOps). */
function otherReview({ segments }: Url): Recognised | null {
  const at = segments.findIndex((word) => word === 'pull-requests' || word === 'pulls' || word === 'pullrequest')
  const [owner, repo] = segments.slice(Math.max(0, at - 2), at).filter((word) => word !== '_git')
  if (at < 0 || !owner || !isNumber(segments[at + 1])) return null
  return { source: 'other', group: 'review', key: `${repo ? `${owner}/${repo}` : owner}#${segments[at + 1]}` }
}

/** `linear.app/<team>/issue/<KEY>/<slug>`. */
function linearItem(url: Url): Recognised | null {
  const key = /(^|\.)linear\.app$/.test(url.host) && after(url, 'issue')
  return key ? { source: 'linear', group: 'issue', key: key.toUpperCase() } : null
}

/** `…/browse/<KEY>`, or a board with `selectedIssue=<KEY>`. */
function jiraItem(url: Url): Recognised | null {
  const key = after(url, 'browse') ?? new URLSearchParams(url.query).get('selectedIssue')
  return key ? { source: 'jira', group: 'issue', key: key.toUpperCase() } : null
}

/** What a full http(s) URL links to; one of an unknown service is `other`. Null: not a full URL. */
export function parse(text: string): Reference | null {
  const url = text.trim()
  const parts = split(url)
  if (!parts) return null
  const found = forgeItem(parts) ?? gitlabItem(parts) ?? otherReview(parts) ?? linearItem(parts) ?? jiraItem(parts) ?? { source: 'other', group: 'issue', key: '' }
  return { url, ...found }
}

const links = new WorktreeLists('worktrees/references.json', Reference.from)

/** The links of the workspace at `worktree`, oldest first. */
export const list = (store: Store, worktree: string): Reference[] => links.of(store, worktree)

/** Every workspace's links, by `worktree_meta.key` (one read of the file for a whole list). */
export const all = (store: Store): Map<string, Reference[]> => links.all(store)

/** Link full URLs to a workspace; none of them when one is not a full URL. Returns how many were not linked yet. */
export function add(store: Store, worktree: string, urls: string[]): number {
  const wanted = urls.map((url) => {
    const reference = parse(url)
    if (!reference) throw new Error(`${url} is not a full URL`)
    return reference
  })
  return links.update(store, worktree, (linked) => {
    const before = linked.length
    for (const reference of wanted) if (!linked.some((l) => l.url === reference.url)) linked.push(reference)
    return linked.length - before
  })
}

/** Unlink by URL or native key. Returns how many links went away. */
export function remove(store: Store, worktree: string, urlOrKey: string): number {
  const wanted = urlOrKey.trim()
  if (!wanted) return 0
  return links.update(store, worktree, (linked) => removeWhere(linked, (l) => l.url === wanted || l.key === wanted))
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** The `issueCommand` of a settings file. */
function commandIn(text: string | null, parseText: (text: string) => unknown): string | null {
  if (text === null) return null
  try {
    const command = (parseText(text) as { issueCommand?: unknown } | null)?.issueCommand
    return typeof command === 'string' ? command : null
  } catch {
    return null
  }
}

/**
 * The issue command of the repository whose main checkout is `root`: `.cosmo/issue-command`, else `issueCommand` in
 * `.cosmo/worktree.json`, else in `cosmo.yaml` (`cosmo.yml`). A blank one counts as none.
 */
export function issueCommand(root: string): string | null {
  const read = (rel: string): string | null => readText(path.join(root, rel))
  const sources = [
    () => read('.cosmo/issue-command'),
    () => commandIn(read('.cosmo/worktree.json'), JSON.parse),
    () => commandIn(read('cosmo.yaml') ?? read('cosmo.yml'), parseYaml)
  ]
  for (const source of sources) {
    const command = source()
    if (command?.trim()) return command.trimEnd()
  }
  return null
}

/** Fill in a template's `{{artifact_url}}` and `{{issue}}` (spaces inside the braces allowed). */
export function renderIssueCommand(template: string, url: string, number: number): string {
  return template.replace(/\{\{ ?(artifact_url|issue) ?\}\}/g, (_, name) => (name === 'issue' ? String(number) : url))
}
