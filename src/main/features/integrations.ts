import * as gh from '../../core/gh'
import { userAsked } from '../../core/git'
import { isNotTrusted } from '../../core/git_trust'
import * as integrations from '../../core/integrations'
import { Connection, type Credential, type IntegrationError, Provider } from '../../core/integrations'
import { which } from '../../core/process'
import { Emitter } from '../../core/util/emitter'
import type { AgentRun } from '../../shared/agents'
import type { AccountInfo, RepoHost, ServiceId, ServiceInfo, SignIn } from '../../shared/integrations'
import type { App } from '../app'
import { hostOfRemote } from '../git/places'
import { snapshot } from '../ipc/live'
import { text } from '../text'

/** What a service said of a sign-in stays true enough for this long. */
const FRESH_MS = 5 * 60_000
const GITHUB = 'github.com'

/** The services Cosmo reads issues, pull requests and pipelines from. A secret comes in once and never goes back to the window. */
export const integrationsFeature = ({ agents, workspaces }: App) => {
  const changes = new Emitter<{ change: void }>()
  const changed = (): void => changes.emit('change')
  integrations.onChange(changed)

  /** GitHub's accounts are gh's: they are asked for when somebody looks. Null: not known yet. */
  let github: gh.GhAccount[] | null = null
  let githubAt = -Infinity
  /** What the services said of the saved sign-ins, by slot. */
  const checked = new Map<string, { at: number; broken: string | null }>()

  async function readGithub(): Promise<void> {
    githubAt = performance.now()
    github = await userAsked(() => gh.accounts()).catch(() => [])
    changed()
  }

  /** Whether a saved sign-in still works. One that cannot be asked now is not broken. */
  async function check(conn: Connection): Promise<void> {
    const slot = Connection.slot(conn)
    const before = checked.get(slot)?.broken ?? null
    checked.set(slot, { at: performance.now(), broken: before })
    const broken = await integrations.credential(conn).then(integrations.verify).then(() => null, (error: IntegrationError) => (error.kind === 'unauthorized' || error.kind === 'not_connected' ? error.message : before))
    if (broken === before) return
    checked.set(slot, { at: performance.now(), broken })
    changed()
  }

  /** Somebody opened the page. */
  function look(force = false): void {
    const due = (at: number): boolean => force || performance.now() - at > FRESH_MS
    if (due(githubAt)) void readGithub()
    for (const conn of integrations.connections()) if (due(checked.get(Connection.slot(conn))?.at ?? -Infinity)) void check(conn)
  }

  const accountOf = (conn: Connection): AccountInfo => {
    const slot = Connection.slot(conn)
    return { slot, name: conn.account, host: conn.provider === 'jira' || conn.url ? integrations.hostOf(conn.url) : (Connection.host(conn) ?? 'linear.app'), how: conn.auth, broken: checked.get(slot)?.broken ?? null, variable: null }
  }
  const githubAccounts = (): AccountInfo[] => (github ?? []).map(({ host, name, works, variable }) => ({ slot: `github ${host} ${name}`, name, host, how: 'cli', broken: works ? null : text('int.expired'), variable }))

  const list = (): ServiceInfo[] => [
    { id: 'github', name: 'GitHub', accounts: githubAccounts(), cli: { name: 'gh', installed: gh.available() } },
    ...Provider.all().map((id): ServiceInfo => ({ id, name: Provider.label(id), accounts: integrations.connections(id).map(accountOf), cli: id === 'gitlab' ? { name: 'glab', installed: which('glab') !== null } : null }))
  ]

  /** What the user typed as a connection; throws when something in it cannot be. */
  function credentialOf({ service, url, email, how, server, secret }: SignIn): Credential {
    const provider = service as Provider
    const site = url.trim() ? integrations.normalizeUrl(url) : ''
    if (site === null || (!site && (provider === 'jira' || provider === 'gitea'))) throw new Error(text('int.bad_url'))
    // The address of the service's own cloud is no address of a server.
    const cloud = /^(www\.)?gitlab\.com$|^dev\.azure\.com$|\.visualstudio\.com$/.test(integrations.hostOf(site))
    return { conn: { ...Connection.default(provider), url: cloud ? '' : site, email: email.trim(), auth: how === 'cli' ? 'cli' : email.trim() ? 'basic' : 'token', server }, secret }
  }

  async function repoHost(root: string): Promise<RepoHost | null> {
    if (!workspaces.get(root).ws.isGit()) return null
    // Nobody asked for this folder: where git may not run yet, it is not known.
    const url = await integrations.remoteUrl(root).catch((error: unknown) => {
      if (isNotTrusted(error)) return null
      throw error
    })
    if (!url) return null
    const repo = integrations.parseRemote(url)
    if (!repo) {
      const host = hostOfRemote(url)
      return host ? { service: null, name: host, host, path: '', url: `https://${host}`, account: null } : null
    }
    const host = repo.host.split(':')[0]!
    const account = repo.forge === 'github' ? github?.find((one) => one.host === host && one.active && one.works)?.name : integrations.connections(repo.forge).find((conn) => Connection.host(conn) === host)?.account
    return { service: repo.forge, name: integrations.Forge.label(repo.forge), host, path: repo.path, url: repo.url, account: account ?? null }
  }

  return {
    call: {
      /** Tries a sign-in without keeping it; whose it is. */
      async verify(sign: SignIn): Promise<string> {
        return (await integrations.verify(credentialOf(sign))).account
      },
      /** Tries it, and keeps it when it works; whose it is. */
      async connect(sign: SignIn): Promise<string> {
        if (sign.service === 'github') {
          const host = integrations.hostOf(sign.url.trim() || GITHUB)
          if (!host) throw new Error(text('int.bad_url'))
          // gh itself has signed in already, in its terminal.
          if (sign.how !== 'cli') await userAsked(() => gh.signInWithToken(host, sign.secret))
          await readGithub()
          return github!.find((one) => one.host === host && one.active)?.name ?? host
        }
        const conn = await integrations.connect(credentialOf(sign))
        checked.set(Connection.slot(conn), { at: performance.now(), broken: null })
        changed()
        return conn.account
      },
      /** For GitHub gh itself is signed out. */
      async disconnect(slot: string): Promise<void> {
        const [service, host, name] = slot.split(' ')
        if (service === 'github' && host) {
          await userAsked(() => gh.signOut({ host, name: name ?? '' }))
          return readGithub()
        }
        checked.delete(slot)
        await integrations.disconnect(slot)
      },
      /** The service's own CLI signs in, in a small terminal: `api.agents.runInput`, `live.agents.run`. */
      cliSignIn(service: ServiceId, url: string): AgentRun {
        const github = service === 'github'
        const host = integrations.hostOf(url.trim() || (github ? GITHUB : 'gitlab.com'))
        if (!host) throw new Error(text('int.bad_url'))
        const { runs } = agents
        const run = runs.tool(github ? 'gh' : 'glab', ['auth', 'login', '--hostname', host, ...(github ? ['--git-protocol', 'https', '--web'] : [])])
        const stop = runs.on('change', (id) => {
          if (id !== run.id || runs.state(id)?.running) return
          stop()
          if (github) void readGithub()
        })
        return run
      },
      lookAgain: (): void => look(true)
    },
    live: {
      /** `githubKnown`: gh has said who is signed in. */
      list: snapshot<'all', { services: ServiceInfo[]; githubKnown: boolean }>(() => ({ services: list(), githubKnown: github !== null }), (_key, tell) => {
        look()
        return changes.on('change', tell)
      }),
      /** Where the repository of a workspace is; null: it has no remote. */
      repo: snapshot<string, RepoHost | null>(repoHost, (_root, tell) => changes.on('change', tell))
    }
  }
}
