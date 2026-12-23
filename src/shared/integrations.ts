import type { Auth, Provider } from '../core/integrations'

/** A service Cosmo reads and writes to: GitHub through its CLI, the others with a sign-in of their own. */
export type ServiceId = 'github' | Provider

export interface AccountInfo {
  /** What it is disconnected by. */
  slot: string
  /** Whose it is, as the service says. */
  name: string
  /** The site (`git.example.com`). */
  host: string
  how: Auth
  /** Its service does not take the sign-in any more; why. */
  broken: string | null
  /** The variable its token comes from: signing out is up to whoever set it. */
  variable: string | null
}

export interface ServiceInfo {
  id: ServiceId
  name: string
  accounts: AccountInfo[]
  /** The CLI it can sign in with, and whether that is installed. */
  cli: { name: 'gh' | 'glab'; installed: boolean } | null
}

/** Where a repository is, by its remote. */
export interface RepoHost {
  /** Null: a service Cosmo does not know. */
  service: ServiceId | null
  name: string
  host: string
  /** `acme/shop`. */
  path: string
  url: string
  /** Who it is read as; null: nobody is signed in there. */
  account: string | null
}

/** What a sign-in needs. The secret goes to the main process once and is never sent back. */
export interface SignIn {
  service: ServiceId
  url: string
  email: string
  how: Auth
  /** Jira Server or Data Center. */
  server: boolean
  secret: string
}
