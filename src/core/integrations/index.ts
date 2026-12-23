/**
 * Issue trackers and forges (Settings → Integrations). Every service is a `Service` with the same `issues`, `reviews` and
 * `pipelines`: `open(connection)` for the trackers, `openRepo(repo, root)` for the forge of a checkout (`detect(root)`).
 * GitHub itself is read through `gh` (`core/gh`), its project boards in `gh_projects`.
 */
import { credential, keychain, type Connection, type Secrets } from './connections'
import type { Service } from './service'

export {
  connect,
  Connection,
  connections,
  credential,
  disconnect,
  onChange,
  Provider,
  setSource,
  source,
  verify,
  type Auth,
  type Credential,
  type Secrets
} from './connections'
export { IntegrationError, type IntegrationErrorKind } from './errors'
export { detect, Forge, openRepo, parseRemote, remoteUrl, type Repo } from './forge'
export { workspaceSlug } from './names'
export * from './service'
export { hostOf, normalizeUrl } from './urls'

/** Linear or a Jira site, with its saved credential. Throws `not_connected` without a connection. */
export async function open(conn: Connection | null | undefined, secrets: Secrets = keychain): Promise<Service> {
  const cred = await credential(conn, secrets)
  return cred.conn.provider === 'jira' ? (await import('./jira')).open(cred) : (await import('./linear')).open(cred)
}
