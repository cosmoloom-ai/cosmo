import type { ServiceId } from '../../../shared/integrations'

type Need = 'needed' | 'optional'

/** What a sign-in asks for besides the token. */
export interface Form {
  /** The text that says which token it takes. */
  hint: string
  /** The address of a server of one's own; `cloud` is meant without it. */
  site?: { need: Need; label: string; cloud?: string; example?: string }
  who?: { need: Need; label: string; example?: string }
  /** What the secret is called. */
  secret: string
  /** The page where a token is made, for the host that was typed. */
  page: (host: string) => string | null
}

const ATLASSIAN = 'https://id.atlassian.com/manage-profile/security/api-tokens'
const onHost = (cloud: string | null, path: string) => (host: string): string | null => (host || cloud ? `https://${host || cloud}${path}` : null)
const EMAIL = { need: 'optional', label: 'int.email', example: 'int.email_example' } as const

const FORMS: Record<ServiceId, Form> = {
  github: { hint: 'int.hint_github', site: { need: 'optional', label: 'int.server_address', cloud: 'github.com' }, secret: 'int.token', page: onHost('github.com', '/settings/tokens/new?scopes=repo,read:org,workflow') },
  gitlab: { hint: 'int.hint_gitlab', site: { need: 'optional', label: 'int.server_address', cloud: 'gitlab.com' }, secret: 'int.token', page: onHost('gitlab.com', '/-/user_settings/personal_access_tokens?scopes=api') },
  bitbucket: { hint: 'int.hint_bitbucket', who: EMAIL, secret: 'int.token', page: () => ATLASSIAN },
  // The page of Azure DevOps is under the organisation, which is not known.
  'azure-devops': { hint: 'int.hint_azure-devops', site: { need: 'optional', label: 'int.server_address', cloud: 'dev.azure.com' }, secret: 'int.token', page: () => null },
  gitea: { hint: 'int.hint_gitea', site: { need: 'needed', label: 'int.server_address', example: 'https://git.example.com' }, secret: 'int.token', page: onHost(null, '/user/settings/applications') },
  linear: { hint: 'int.hint_linear', secret: 'int.token', page: () => 'https://linear.app/settings/account/security' },
  jira: { hint: 'int.hint_jira', site: { need: 'needed', label: 'int.site', example: 'https://example.atlassian.net' }, who: EMAIL, secret: 'int.token', page: () => ATLASSIAN }
}
const JIRA_SERVER: Form = {
  hint: 'int.hint_jira_server', site: { need: 'needed', label: 'int.server_address', example: 'https://jira.example.com' }, who: { need: 'optional', label: 'int.username' }, secret: 'int.password_or_token', page: onHost(null, '/secure/ViewProfile.jspa')
}

export const formOf = (service: ServiceId, server: boolean): Form => (service === 'jira' && server ? JIRA_SERVER : FORMS[service])
/** Several sites, each with a sign-in of its own. */
export const takesSeveral = (service: ServiceId): boolean => FORMS[service].site !== undefined
/** The host in what was typed; empty while it is none. */
export const hostIn = (url: string): string => /^(?:https?:\/\/)?([\w-]+(?:\.[\w-]+)+(?::\d+)?)(?:\/|$)/i.exec(url.trim())?.[1] ?? ''
