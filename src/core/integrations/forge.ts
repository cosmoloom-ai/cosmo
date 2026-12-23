import * as process from '../process'
import { Connection, connections, credential, keychain, type Provider, type Secrets } from './connections'
import { IntegrationError } from './errors'
import type { Service } from './service'
import { hostName, hostOf } from './urls'

/** Where a repository is hosted. GitHub is read through `gh` (`core/gh`), the others are providers of Settings → Integrations. */
export type Forge = 'github' | Extract<Provider, 'gitlab' | 'bitbucket' | 'azure-devops' | 'gitea'>

const GIT_LIMIT = 10_000
const LABELS: Record<Forge, string> = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', 'azure-devops': 'Azure DevOps', gitea: 'Gitea' }

export const Forge = { label: (forge: Forge): string => LABELS[forge] }

export interface Repo {
  forge: Forge
  host: string
  /** Where the repositories are: the site, for Azure DevOps with the organization or collection. */
  web: string
  /** `owner/name`; GitLab groups may be deeper, Azure DevOps has `project/name`. */
  path: string
  /** Its page. */
  url: string
}

/** Hosts of the clouds, with those that take SSH on the web port. A host that only looks like a forge never becomes one: no token goes there. */
const CLOUDS: Record<string, Forge> = {
  'github.com': 'github',
  'ssh.github.com': 'github',
  'gitlab.com': 'gitlab',
  'altssh.gitlab.com': 'gitlab',
  'bitbucket.org': 'bitbucket',
  'altssh.bitbucket.org': 'bitbucket',
  'codeberg.org': 'gitea'
}

interface Remote {
  /** With the port, when it is one of a web address. */
  host: string
  http: boolean
  path: string[]
}

/** The repository a git remote names, on a cloud or on a server connected in Settings; null for any other. */
export function parseRemote(url: string, known: readonly Connection[] = connections()): Repo | null {
  const remote = splitRemote(url)
  if (!remote) return null
  const name = hostName(remote.host)
  if (/^(ssh\.)?dev\.azure\.com$|\.visualstudio\.com$/.test(name)) return azureCloud(name, remote.path)
  const cloud = CLOUDS[name] ?? (name.includes('github') || name.endsWith('.ghe.com') ? 'github' : null)
  if (cloud) return repoAt(cloud, `https://${name.replace(/^(alt)?ssh\./, '')}`, remote.path)
  const conn = connectionFor(remote.host, known)
  if (!conn) return null
  const { pathname } = new URL(conn.url)
  // The server may live under a path of its own (`https://acme.io/gitlab`).
  const base = pathname.split('/').filter(Boolean)
  const inside = base.length > 0 && base.every((part, i) => remote.path[i]?.toLowerCase() === part.toLowerCase())
  return repoAt(conn.provider as Forge, conn.url, inside ? remote.path.slice(base.length) : remote.path)
}

/** The connection of a self-hosted server: the one on the same port, else on the same host (an SSH port says nothing). */
function connectionFor(host: string, known: readonly Connection[]): Connection | null {
  const servers = known.filter((c) => c.url && (c.provider === 'gitlab' || c.provider === 'gitea' || c.provider === 'azure-devops'))
  return servers.find((c) => hostOf(c.url) === host) ?? servers.find((c) => hostName(hostOf(c.url)) === hostName(host)) ?? null
}

function splitRemote(url: string): Remote | null {
  const text = url.trim()
  if (text.includes('://')) {
    const parsed = URL.parse(text)
    if (!parsed?.hostname) return null
    const http = /^https?:$/.test(parsed.protocol)
    return { host: (http ? parsed.host : parsed.hostname).toLowerCase(), http, path: segments(parsed.pathname) }
  }
  // [user@]host:path. A single letter is a Windows drive.
  const scp = /^(?:[^@/\\]+@)?([^@/\\:]{2,}):(?!\/\/)(.+)$/.exec(text)
  return scp ? { host: scp[1]!.toLowerCase(), http: false, path: segments(scp[2]!) } : null
}

function segments(path: string): string[] {
  const parts = path.split(/[?#]/)[0]!.replace(/\/+$/, '').replace(/\.git$/, '').split('/').filter(Boolean)
  return parts.map((part) => {
    try {
      return decodeURIComponent(part)
    } catch {
      return part
    }
  })
}

function repoAt(forge: Forge, web: string, path: string[]): Repo | null {
  if (forge === 'azure-devops') return azureRepo(web, path)
  if (path.length < 2) return null
  const full = (forge === 'gitlab' ? path : path.slice(-2)).join('/')
  return { forge, host: hostOf(web), web, path: full, url: `${web}/${full}` }
}

/** `dev.azure.com/org/…`, `org.visualstudio.com/[DefaultCollection/]…`, and `v3/org/…` over SSH. */
function azureCloud(host: string, path: string[]): Repo | null {
  const parts = path[0] === 'v3' ? path.slice(1) : path
  const own = host.endsWith('.visualstudio.com') && host !== 'vs-ssh.visualstudio.com'
  const org = own ? host.split('.')[0] : parts[0]
  if (!org) return null
  return azureRepo(`https://dev.azure.com/${org}`, own ? parts.filter((p) => p.toLowerCase() !== 'defaultcollection') : parts.slice(1))
}

const AZURE_MARKS = new Set(['_git', '_ssh', '_optimized', '_full'])

/** `project/_git/name`; the project is left out when it is called like the repository. */
function azureRepo(web: string, path: string[]): Repo | null {
  const [project, name = project] = path.filter((part) => !AZURE_MARKS.has(part))
  if (!project || !name) return null
  return { forge: 'azure-devops', host: hostOf(web), web, path: `${project}/${name}`, url: `${web}/${encodeURIComponent(project)}/_git/${encodeURIComponent(name)}` }
}

/** The address of `origin`, else of the first remote. */
export async function remoteUrl(root: string): Promise<string | null> {
  const listed = await process.run('git', ['remote', '-v'], { cwd: root, limit: GIT_LIMIT }).catch((e: unknown) => {
    // git answered: not a repository.
    if (e instanceof process.RunError && e.kind === 'failed') return ''
    throw e
  })
  const remotes = [...listed.matchAll(/^(\S+)\t(.+?) \(fetch\)/gm)]
  return (remotes.find(([, name]) => name === 'origin') ?? remotes[0])?.[2] ?? null
}

/** The repository a checkout came from; null when no known forge hosts it. */
export async function detect(root: string): Promise<Repo | null> {
  const url = await remoteUrl(root)
  return url === null ? null : parseRemote(url)
}

/**
 * The reviews, issues and pipelines of the repository checked out in `root`. A token only ever goes to the host it was saved for, and
 * without a connection to that host nothing is asked of it, not even what anybody may read.
 */
export async function openRepo(repo: Repo, root: string, secrets: Secrets = keychain): Promise<Service> {
  if (repo.forge === 'github') throw new IntegrationError('not_connected')
  const own = connections(repo.forge).filter((c) => Connection.host(c) === hostName(repo.host))
  const cred = await credential(own.find((c) => c.url === repo.web) ?? own[0], secrets)
  switch (repo.forge) {
    case 'gitlab':
      return (await import('./gitlab')).open(repo, cred, root)
    case 'gitea':
      return (await import('./gitea')).open(repo, cred)
    case 'bitbucket':
      return (await import('./bitbucket')).open(repo, cred)
    case 'azure-devops':
      return (await import('./azure_devops')).open(repo, cred)
  }
}
