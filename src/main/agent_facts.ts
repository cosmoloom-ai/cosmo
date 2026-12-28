import * as accounts from '../core/accounts'
import { Accounts, Provider } from '../core/accounts'
import * as auth from '../core/agent_auth'
import * as integrations from '../core/agent_integrations'
import { AppConfig, type ProviderSettings } from '../core/config'
import * as home from '../core/home'
import { now } from '../core/model'
import { type AgentKind, AgentKind as Kind, AgentSpec, detect, models } from '../core/providers'
import { clock } from '../core/session/limits'
import type { AccountInfo, AgentInfo, AgentList, AgentPage, IntegrationInfo } from '../shared/agents'

/** What the core knows of the agents, put together for the window. Nothing here starts a program. */

export function agentList(config: Readonly<AppConfig>): AgentList {
  return {
    agents: detect.listed().map((kind) => agentInfo(AppConfig.provider(config, kind))),
    default_agent: config.default_agent,
    auto_switch: accounts.get().auto_switch
  }
}

function agentInfo(settings: ProviderSettings): AgentInfo {
  const { kind, default_model: model, default_effort: effort, default_permission: permission } = settings
  const spec = Kind.spec(kind)
  const { name, homepage, permissions: can, only_connected } = spec
  const has = { plan: can.plan ?? can.ask, auto: can.accept_edits ?? can.auto, full: can.full ?? can.full_env ?? only_connected }
  return {
    id: kind,
    name,
    installed: detect.installed(kind),
    lost_command: detect.installed(kind) === false && settings.command !== spec.command ? settings.command : null,
    off: settings.disabled,
    homepage,
    install: AgentSpec.installHint(spec),
    available: AgentSpec.availableHere(spec),
    models: models.modelChoices(settings).map(({ id, label }) => ({ id, label, efforts: models.effortChoices(settings, id), default_effort: models.defaultEffort(settings, id) })),
    default_model: models.defaultModel(settings)?.id ?? null,
    takes_model: AgentSpec.takesModel(spec),
    efforts: models.effortChoices(settings, 'default'),
    permissions: ['cli', ...(['plan', 'auto', 'full'] as const).filter((mode) => has[mode])],
    defaults: { model, effort, permission },
    listing: models.running(kind),
    accounts: accountsOf(kind)
  }
}

function accountsOf(kind: AgentKind): AccountInfo[] {
  const provider = Provider.of(kind)
  const all = accounts.get()
  const active = provider && (Accounts.active(all, provider)?.id ?? null)
  const about = (id: string | null, label: string): AccountInfo => {
    const until = provider && Accounts.coolingUntil(all, provider, id, now())
    return { id, label, status: auth.cached(kind, id), checking: auth.checking(kind, id), active: id === active, limit_until: until ? clock(until) : null }
  }
  return [about(null, ''), ...(provider ? Accounts.of(all, provider).map(({ id, label }) => about(id, label)) : [])]
}

export function agentPage(config: Readonly<AppConfig>, kind: AgentKind, key_saved: boolean): AgentPage {
  const settings = AppConfig.provider(config, kind)
  const spec = Kind.spec(kind)
  const provider = Provider.of(kind)
  return {
    id: kind,
    command: settings.command,
    usual_command: spec.only_connected ? [spec.command, ...spec.connection!.args].map(quoted).join(' ') : spec.command,
    extra_args: settings.extra_args.map(quoted).join(' '),
    extra_models: settings.extra_models.join('\n'),
    env: [...settings.env].map(([name, value]) => `${name}=${value}`).join('\n'),
    auth: settings.auth,
    key_env: spec.key_env,
    key_saved,
    can: { login: auth.supports(kind, 'login'), device_login: auth.supports(kind, 'device_login'), logout: auth.supports(kind, 'logout') },
    connects: spec.connection !== null && !spec.only_connected,
    added: spec.only_connected,
    in_terminal: settings.in_terminal,
    many_accounts: provider !== null,
    login_folder: provider ? home.short(Provider.systemHome(provider)) : '',
    lists_models: models.canList(kind),
    integration: integrationOf(kind),
    port: kind === 'ollama' ? (settings.ollama_port ?? 11434) : null
  }
}

function integrationOf(kind: AgentKind): IntegrationInfo | null {
  const target = integrations.Target.forAgent(kind)
  return target && {
    status: integrations.status(target).kind,
    state: integrations.Target.reportsState(target),
    file: home.short(integrations.Target.mainFile(target))
  }
}

/** An argument as one writes it in a command line that `tokenize` reads. */
export const quoted = (arg: string): string => (/^[^\s'"\\]+$/.test(arg) ? arg : process.platform === 'win32' ? `"${arg}"` : `'${arg.replaceAll("'", `'\\''`)}'`)
