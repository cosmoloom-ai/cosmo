import path from 'node:path'
import * as integrations from '../../core/integrations'
import { Connection, type Forge, Provider } from '../../core/integrations'
import { mapLimit } from '../../core/util/async'
import { samePath } from '../../core/util/paths'
import { list as worktrees } from '../../core/worktrees'
import type { ForgePlaces, IssuePlace, Part, RepositoryPlace } from '../../shared/forge'
import { text } from '../text'
import { repositoriesIn } from './repositories'

const AT_ONCE = 8

/** What Cosmo reads of each forge. */
export const HAS: Record<Forge, readonly Part[]> = { github: ['pulls', 'issues', 'runs'], gitlab: ['pulls', 'issues', 'runs'], bitbucket: ['pulls'], 'azure-devops': ['pulls'], gitea: ['pulls'] }

/** The host of a remote on the web that is none of the known forges. */
export const hostOfRemote = (url: string): string | null => /^(?:\w+:\/\/)?(?:[^@/]+@)?([\w.-]+\.[\w-]+)(?=[:/])/.exec(url)?.[1] ?? null

/** Where a repository is. One whose remote says nothing is taken for GitHub's: `gh` knows servers of its own, and says what is missing. */
async function placeOf(cwd: string, repository: string): Promise<RepositoryPlace> {
  // Not trusted, or no git on this computer: the lists say it, and how to change it. The trackers work all the same.
  const url = await integrations.remoteUrl(cwd).catch(() => null)
  const repo = url === null ? null : integrations.parseRemote(url)
  if (!repo) return { cwd, repository, service: 'github', name: integrations.Forge.label('github'), host: (url !== null && hostOfRemote(url)) || '', path: '', has: HAS.github, closed: true }
  return { cwd, repository, service: repo.forge, name: integrations.Forge.label(repo.forge), host: repo.host, path: repo.path, has: HAS[repo.forge], closed: repo.forge === 'github' }
}

/** The repositories of a project: itself, or those in it. */
export async function repositoryPlaces(root: string): Promise<RepositoryPlace[]> {
  const inner = await repositoriesIn(root, root)
  return inner.length === 0 ? [await placeOf(root, '')] : mapLimit(inner, AT_ONCE, ({ id, path }) => placeOf(path, id))
}

const TRACKERS = ['linear', 'jira'] as const

/** The trackers: every site that is connected, and those that are not, to sign in to. */
export function trackers(root: string): IssuePlace[] {
  return TRACKERS.flatMap((service): IssuePlace[] => {
    const place = { kind: 'list' as const, service, name: Provider.label(service), cwd: root }
    const connected = integrations.connections(service).map((conn): IssuePlace => {
      const slot = Connection.slot(conn)
      const host = conn.url ? integrations.hostOf(conn.url) : ''
      return { ...place, id: slot, source: slot, hint: host || conn.account, host, connected: true }
    })
    return connected.length > 0 ? connected : [{ ...place, id: service, source: service, hint: '', host: '', connected: false }]
  })
}

/** Where the issues of a project come from, and the one that was chosen. A project's own repository goes first. */
export async function placesOf(root: string): Promise<ForgePlaces> {
  const repositories = await repositoryPlaces(root)
  const own = repositories.flatMap(({ cwd, repository, service, name, host, path, has }): IssuePlace[] => {
    const start = repository && `${repository}/`
    const place = { service, source: service, name, hint: repository || path, host, cwd, connected: true }
    return [
      ...(has.includes('issues') ? [{ ...place, id: `${start}${service}`, kind: 'list' as const }] : []),
      // Its boards need the repository on GitHub itself.
      ...(service === 'github' && path ? [{ ...place, id: `${start}projects`, kind: 'board' as const }] : [])
    ]
  })
  const issues = [...own, ...trackers(root)]
  const chosen = integrations.source(root)
  // Before several sites could be chosen, only the service was kept.
  const kept = issues.find(({ id }) => id === chosen) ?? (chosen === null ? undefined : issues.find(({ service, kind }) => service === chosen && kind === 'list'))
  return { repositories, issues, issuesFrom: (kept ?? issues[0]!).id }
}

/** The repository of the project that a checkout belongs to, as its items are named; empty when the project is the repository. */
export async function repositoryOf(root: string, cwd: string): Promise<string> {
  const places = await repositoryPlaces(root)
  const own = places.find((place) => samePath(place.cwd, cwd)) ?? places.find(({ repository }) => repository && cwd.split(path.sep).join('/').endsWith(`/${repository}`))
  return (own ?? places[0]!).repository
}

/** The checkout of a branch on this computer. */
export const folderOf = async (cwd: string, branch: string): Promise<string | null> => (await worktrees(cwd)).find((tree) => tree.branch === branch)?.path ?? null
/** A branch is not on this computer: an agent needs a checkout of it first. */
export const noCheckout = (branch: string): Error => Object.assign(new Error(text('forge.no_checkout', { branch })), { kind: 'no_checkout', data: { branch } })

export const isTracker = (source: string): boolean => TRACKERS.some((service) => source === service || source.startsWith(`${service}:`))
