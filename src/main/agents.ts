import * as accounts from '../core/accounts'
import { Accounts, Provider } from '../core/accounts'
import * as auth from '../core/agent_auth'
import { AppConfig, ProviderSettings, secrets } from '../core/config'
import { tokenize } from '../core/editor_settings'
import { now } from '../core/model'
import { type AgentKind, agentOffers, AgentKind as Kind, detect, type Env, models, ownAgents } from '../core/providers'
import { which } from '../core/process'
import { importLoginShellPath } from '../core/shells'
import { logWarn } from '../core/store'
import { Emitter } from '../core/util/emitter'
import { reason } from '../core/util/paths'
import type { AgentList, AgentOffer, AgentPage, AgentPatch, AgentRun } from '../shared/agents'
import { agentList, agentPage, quoted } from './agent_facts'
import { AgentRuns } from './agent_runs'
import type { Settings } from './settings'
import { text, why } from './text'

/** How often the saved accounts are looked at while someone sees them: sessions and `cosmo accounts` change them, too, and limits end. */
const ACCOUNTS_MS = 3000
/** An agent to download can be some 100 MB. */
const DOWNLOAD_MS = 20 * 60_000

/** The saved accounts and which of their limits still hold, to compare. */
function accountsNow(): string {
  const all = accounts.get()
  return JSON.stringify([all, Object.values(all.cooldowns ?? {}).map((until) => until > now())])
}

/** The coding agents of this computer: which are there, signed in and turned on, what they offer, and how the user set them up. */
export class Agents extends Emitter<{ change: void }> {
  readonly runs: AgentRuns
  /** Whether a key is in the keychain, by its entry there: asking it is slow, and asks the user on some systems. */
  private readonly keys = new Map<string, boolean>()
  /** The offers that are being fetched, by their ids. */
  private readonly adding = new Map<string, Promise<AgentKind>>()
  private followers = 0
  private isStarted = false
  private watch: NodeJS.Timeout | undefined

  constructor(private readonly settings: Settings) {
    super()
    this.runs = new AgentRuns(settings, (run, account) => void this.afterRun(run, account))
    detect.onChange(() => this.emit('change'))
    settings.on('change', () => this.emit('change'))
  }

  /** Once after the start: which agents are there, who is signed in, which models they have now. The window does not wait for it. */
  async start(): Promise<void> {
    await this.look()
    const due = this.present().filter((settings) => models.due(settings, 'launch'))
    await models.listAll(due, (kind, listed) => this.keep(kind, listed))
    this.isStarted = true
  }

  list(): AgentList {
    return agentList(this.settings.get())
  }

  async page(kind: AgentKind): Promise<AgentPage> {
    const { key_slot } = Kind.spec(kind)
    if (key_slot && !this.keys.has(key_slot)) this.keys.set(key_slot, (await secrets.get(kind)) !== null)
    return agentPage(this.settings.get(), kind, key_slot !== null && this.keys.get(key_slot)!)
  }

  /** Follows everything `list` and `page` say. Returns how to stop. */
  follow(changed: () => void): () => void {
    const stop = this.on('change', changed)
    if (this.followers++ === 0) {
      let last = accountsNow()
      this.watch = setInterval(() => {
        const seen = accountsNow()
        if (seen !== last) this.emit('change')
        last = seen
      }, ACCOUNTS_MS)
    }
    return () => {
      stop()
      if (--this.followers === 0) clearInterval(this.watch)
    }
  }

  /** The agents on this computer, with the settings they run with. */
  private present(): ProviderSettings[] {
    return detect.listed().filter((kind) => detect.installed(kind)).map((kind) => this.of(kind))
  }
  private of(kind: AgentKind): ProviderSettings {
    return AppConfig.provider(this.settings.get(), kind)
  }

  /** The user wants to know now: they may have installed one, or signed in somewhere else. */
  async checkAgain(): Promise<void> {
    await importLoginShellPath()
    await this.look()
    void this.askEach(this.present().filter(({ listed }) => !listed?.models.length))
  }

  /** The window is in front again: an agent may have been installed meanwhile. That reads folders; only a new agent is run. */
  async lookForNew(): Promise<void> {
    if (!this.isStarted) return
    const there = new Set(await detect.installedAgents(this.settings.get()))
    if (Kind.all().every((kind) => detect.installed(kind) === there.has(kind))) return
    const known = new Set(this.present().map(({ kind }) => kind))
    await detect.refresh(this.settings.get())
    const found = this.present().filter(({ kind }) => !known.has(kind))
    await Promise.all(found.map(({ kind }) => this.readSignIn(kind, null)))
    await this.askEach(found)
  }

  /** One after the other, as after the start. */
  private async askEach(all: ProviderSettings[]): Promise<void> {
    for (const { kind, disabled } of all) if (!disabled) await this.askAgain(kind)
  }

  private async look(): Promise<void> {
    await detect.refresh(this.settings.get())
    await Promise.all(this.present().flatMap(({ kind }) => this.accountsOf(kind).map((account) => this.readSignIn(kind, account))))
  }

  /** After something about one agent changed: is it there, and who is signed in? */
  private async lookAgain(kind: AgentKind, account: string | null): Promise<void> {
    await detect.refresh(this.settings.get())
    if (detect.installed(kind)) await this.readSignIn(kind, account)
  }

  private async afterRun({ agent, what }: { agent: AgentKind; what: AgentRun['what'] }, account: string | null): Promise<void> {
    // An installer may have made a folder that the user's shell only now has on its PATH.
    if (what === 'install') await importLoginShellPath()
    const before = JSON.stringify(auth.cached(agent, account))
    await this.lookAgain(agent, account)
    // Which models there are depends on the login.
    const changed = what === 'install' || JSON.stringify(auth.cached(agent, account)) !== before
    if (changed && detect.installed(agent)) await this.askAgain(agent)
  }

  private accountsOf(kind: AgentKind): (string | null)[] {
    const provider = Provider.of(kind)
    return [null, ...(provider ? Accounts.of(accounts.get(), provider).map(({ id }) => id) : [])]
  }

  private async readSignIn(kind: AgentKind, account: string | null): Promise<void> {
    try {
      await auth.refresh(this.of(kind), account)
    } catch (error) {
      logWarn(`${Kind.label(kind)}: reading its sign-in failed: ${reason(error)}`)
    }
  }

  /** Asks an agent for its models: when a picker opens and the last answer is old, or because the user wants it now. */
  async listModels(kind: AgentKind, cause: 'picker' | 'forced'): Promise<void> {
    const settings = this.of(kind)
    if (!models.due(settings, cause)) return
    const asked = models.list(settings)
    this.emit('change')
    try {
      this.keep(kind, await asked)
    } catch (error) {
      if (cause === 'forced') throw new Error(text('models.failed', { agent: Kind.label(kind), error: why(error) }))
      logWarn(`${Kind.label(kind)}: listing its models failed: ${reason(error)}`)
    } finally {
      this.emit('change')
    }
  }

  /**
   * Something changed what the agent offers: it is asked however fresh its last answer is. A question that is under way was asked
   * before the change, for example with another login, so its answer does not count.
   */
  private async askAgain(kind: AgentKind): Promise<void> {
    await models.settled(kind)
    return this.listModels(kind, 'forced').catch((error: unknown) => logWarn(reason(error)))
  }

  /** Saved only when it says something new; that it is fresh is remembered either way. */
  private keep(kind: AgentKind, listed: models.ListedModels): void {
    const saved = AppConfig.providerMut(this.settings.get(), kind)
    if (models.isNews(saved.listed, listed)) this.settings.update(() => void (saved.listed = listed))
    else saved.listed = listed
    this.emit('change')
  }

  setDefault(kind: AgentKind): void {
    this.settings.update((config) => {
      config.default_agent = kind
      config.default_agent_chosen = true
      AppConfig.providerMut(config, kind).disabled = false
    })
  }

  /** Changes the settings of one agent. Throws when a value cannot be used; nothing is changed then. */
  async change(kind: AgentKind, patch: AgentPatch): Promise<void> {
    const before = AppConfig.providerMut(this.settings.get(), kind)
    const changes = read(kind, patch)
    // Another local server has other models.
    const moved = 'ollama_port' in changes && changes.ollama_port !== before.ollama_port
    const other = 'command' in changes && changes.command !== before.command
    this.settings.update((config) => void Object.assign(AppConfig.providerMut(config, kind), changes, moved && { listed: null }))
    if (other || patch.auth || patch.env !== undefined) await this.lookAgain(kind, null)
    if (moved || other) await this.askAgain(kind)
  }

  /** Keeps an API key in the keychain and has the agent use it; an empty one is forgotten. */
  async setKey(kind: AgentKind, key: string): Promise<void> {
    await secrets.set(kind, key)
    this.keys.clear()
    this.settings.update((config) => void (AppConfig.providerMut(config, kind).auth = key.trim() ? 'api_key' : 'subscription'))
    await this.readSignIn(kind, null)
  }

  /** Saves another account; it is used once the user signed in and chose it. Returns its id. */
  async addAccount(kind: AgentKind, label: string): Promise<string> {
    const provider = Provider.of(kind)
    if (!provider) throw new Error(`${Kind.label(kind)} has one account`)
    const account = accounts.update((all) => Accounts.add(all, provider, label))
    this.emit('change')
    await accounts.prepareHome(account)
    return account.id
  }

  renameAccount(id: string, label: string): void {
    if (!label.trim()) return
    accounts.update((all) => {
      const account = Accounts.get(all, id)
      if (account) account.label = label.trim()
    })
    this.emit('change')
  }

  /** New sessions of the agent run under this account; null: the System default. */
  useAccount(kind: AgentKind, id: string | null): void {
    const provider = Provider.of(kind)
    if (!provider) return
    accounts.update((all) => Accounts.setActive(all, provider, id))
    this.emit('change')
    void this.askAgain(kind)
  }

  /** Forgets an account and its login. What it shares with the System default stays. */
  async removeAccount(id: string): Promise<void> {
    const account = Accounts.get(accounts.get(), id)
    if (!account) return
    accounts.update((all) => Accounts.remove(all, id))
    this.emit('change')
    await accounts.deleteHome(account)
  }

  // ---- agents that the user adds ----

  /** What the protocol's registry offers now. */
  async offers(): Promise<AgentOffer[]> {
    return (await agentOffers.offers()).map((offer) => {
      const { start, ...about } = offer
      const added = agentOffers.addedFrom(offer)
      return {
        ...about,
        start: start && (start.archive ? new URL(start.archive.url).host : [start.command, ...start.args].map(quoted).join(' ')),
        download: Boolean(start?.archive),
        missing: start && !start.archive && which(start.command) === null ? start.command : null,
        adding: this.adding.has(offer.id),
        added: added?.offer ? { agent: added.id, version: added.offer.version } : null
      }
    })
  }

  /** Adds one of the registry, or brings it up to the version there; asked twice, it is done once. */
  addOffered(id: string): Promise<AgentKind> {
    const running = this.adding.get(id) ?? this.addOffer(id).finally(() => this.adding.delete(id))
    this.adding.set(id, running)
    return running
  }

  /** The registry is asked again: what was shown can be old. */
  private async addOffer(id: string): Promise<AgentKind> {
    const offer = (await agentOffers.offers()).find((one) => one.id === id)
    if (!offer) throw new Error(text('agents.offer_gone'))
    const before = agentOffers.addedFrom(offer)
    const kind = await agentOffers.addOffer(offer, AbortSignal.timeout(DOWNLOAD_MS))
    if (!before) return this.added(kind)
    const { command, env } = ownAgents.ownAgent(kind)!
    this.settings.update((config) => {
      const mine = AppConfig.providerMut(config, kind)
      // Its new version is another program; a command of the user's own stays.
      if (mine.command === before.command) mine.command = command
      mine.env = envAfter(before.env, env, mine.env)
    })
    return this.lookAt(kind)
  }

  /** Adds the agent that `line` makes speak the protocol. */
  addOwn(name: string, line: string): Promise<AgentKind> {
    const [command, ...args] = tokenize(line)
    if (!name.trim() || !command) throw new Error(text('agents.own_needs'))
    const id = ownAgents.idFor(name)
    ownAgents.keepAgent({ id, name: name.trim(), command, args, env: [], homepage: '', offer: null })
    return this.added(id)
  }

  /** It begins with settings of its own: some can be left of another that had this id. */
  private added(kind: AgentKind): Promise<AgentKind> {
    this.settings.update((config) => {
      config.providers = [...config.providers.filter((one) => one.kind !== kind), ProviderSettings.default(kind)]
    })
    return this.lookAt(kind)
  }

  private async lookAt(kind: AgentKind): Promise<AgentKind> {
    await detect.refresh(this.settings.get())
    void this.askAgain(kind)
    return kind
  }

  /** Takes an agent the user added off the list, with its settings and its download. Its conversations stay. */
  async removeOwn(kind: AgentKind): Promise<void> {
    const own = ownAgents.ownAgent(kind)
    if (!own) return
    ownAgents.forgetAgent(kind)
    this.settings.update((config) => {
      config.providers = config.providers.filter((one) => one.kind !== kind)
      if (config.default_agent === kind) config.default_agent = Kind.default()
    })
    await detect.refresh(this.settings.get())
    await agentOffers.removeDownloads(own.id)
  }

  setAutoSwitch(on: boolean): void {
    accounts.update((all) => void (all.auto_switch = on))
    this.emit('change')
  }
}

/** The variables of an agent whose new version wants others: what the user changed, or took away, stays so. */
export function envAfter(before: Env, now: Env, mine: ReadonlyMap<string, string>): Map<string, string> {
  const old = new Map(before)
  const own = [...mine].filter(([name, value]) => old.get(name) !== value)
  const removed = [...old.keys()].filter((name) => !mine.has(name))
  return new Map([...now.filter(([name]) => !removed.includes(name)), ...own])
}

const NAME = /^[A-Za-z_]\w*$/

/** The settings a patch means. */
function read(kind: AgentKind, { off, auth: mode, command, extra_args, extra_models, env, port, in_terminal, defaults = {} }: AgentPatch): Partial<ProviderSettings> {
  if (port !== undefined && port !== null && !(Number.isInteger(port) && port > 0 && port < 65_536)) throw new Error(text('settings.ollama_bad_port'))
  return {
    ...(off !== undefined && { disabled: off }),
    ...(mode && { auth: mode }),
    ...(command !== undefined && { command: command.trim() || Kind.spec(kind).command }),
    ...(extra_args !== undefined && { extra_args: tokenize(extra_args) }),
    ...(extra_models !== undefined && { extra_models: [...new Set(extra_models.split(/[\s,]+/).filter(Boolean))] }),
    ...(env !== undefined && { env: readEnv(env) }),
    ...(in_terminal !== undefined && { in_terminal }),
    ...(port !== undefined && { ollama_port: port === 11434 ? null : port }),
    ...(defaults.model !== undefined && { default_model: defaults.model }),
    ...(defaults.effort && { default_effort: defaults.effort }),
    ...(defaults.permission && { default_permission: defaults.permission })
  }
}

/** `NAME=value` lines. The value is everything after the first `=`. */
function readEnv(lines: string): Map<string, string> {
  return new Map(lines.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const at = line.indexOf('=')
    const name = line.slice(0, Math.max(at, 0)).trim()
    if (!NAME.test(name)) throw new Error(text('settings.env_bad', { line: line.slice(0, 40) }))
    return [name, line.slice(at + 1).trim()]
  }))
}
