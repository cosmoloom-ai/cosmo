import type { AgentKind, Permission } from '../../../core/providers'
import { Effort } from '../../../core/providers/choices'
import { type AccountInfo, type AgentChoice, type AgentInfo, type AgentList, effortsOf, effortThatFits, modelOf } from '../../../shared/agents'
import type { IconName } from '../../kit/icon'
import { t, textOr } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'

/** The agents of this computer, kept up to date; `undefined` until they are known. */
export const useAgents = (): AgentList | undefined => useLive(live.agents.list, 'all')

export const agentOf = (list: AgentList | undefined, id: string): AgentInfo | undefined => list?.agents.find((agent) => agent.id === id)

/** The agents to choose from: installed and not taken out of the menus. `keep` stays among them, whatever it is. */
export const offered = ({ agents }: AgentList, keep?: AgentKind): AgentInfo[] => agents.filter(({ id, installed, off }) => id === keep || (installed && !off))

/** An agent as it starts when nothing else is chosen. */
export const startChoice = ({ id, defaults }: AgentInfo): AgentChoice => ({ agent: id, ...defaults })

/** Another model, with an effort it takes. */
export const withModel = (agent: AgentInfo, choice: AgentChoice, model: string): AgentChoice => ({ ...choice, model, effort: effortThatFits(effortsOf(agent, model), choice.effort) })

/** The name of a model. For `default` the one it is when its agent says so: `Default · GPT-6.3-Astra`. */
export function modelText(agent: AgentInfo | undefined, model: string): string {
  const known = agent && modelOf(agent, model)
  if (model !== 'default' && model) return known?.label ?? model
  if (agent && !agent.takes_model) return t('picker.own_model')
  return known ? t('picker.default_is', { what: known.label }) : t('picker.default_model')
}

/** The name of an effort. A level Cosmo has no word for is called what its CLI calls it. */
export const effortText = (effort: Effort): string => textOr(Effort.key(effort), Effort.plainName(effort))

/** The same in a list for `model`, where `default` says which level that is: `Default · Low`. */
export function effortChoiceText(agent: AgentInfo, model: string, effort: Effort): string {
  if (effort !== 'default') return effortText(effort)
  const own = modelOf(agent, model)?.default_effort
  return own ? t('picker.default_is', { what: effortText(own) }) : t('picker.default')
}

/** `Opus 5.6 · High`: what is left to the agent is not named, except its model. */
export const choiceText = (agent: AgentInfo | undefined, { model, effort }: Pick<AgentChoice, 'model' | 'effort'>): string =>
  [modelText(agent, model), ...(effort === 'default' ? [] : [effortText(effort)])].join(' · ')

export const PERMISSION_ICONS: Record<Permission, IconName> = { inherit: 'corner-down-right', cli: 'sliders-horizontal', plan: 'clipboard-list', auto: 'hand', full: 'zap' }
export const permissionText = (permission: Permission): string => t(`perm.${permission}`)

/** The modes to choose from; a member of a crew can follow its leader. */
export const permissionsFor = (member: boolean): Permission[] => [...(member ? ['inherit' as const] : []), 'cli', 'plan', 'auto', 'full']

/** What a mode means for this agent: some have no flag for it. */
export const permissionHint = (agent: AgentInfo | undefined, permission: Permission): string =>
  t(agent && permission !== 'inherit' && !agent.permissions.includes(permission) ? 'perm.unsupported' : `perm.${permission}.desc`)

/** New sessions of it would only ask to sign in. */
export const signedOut = ({ accounts }: AgentInfo): boolean => accounts.find(({ active }) => active)?.status?.state === 'signed_out'

/** How an agent is signed in under an account, in words. */
export function signInText(account: AccountInfo | undefined, agent: string): string {
  const { status, checking } = account ?? { status: null, checking: false }
  if (!status || status.state === 'unknown') return t(checking ? 'login.checking' : 'login.unknown', { agent })
  if (status.state === 'signed_out') return t('login.signed_out')
  if (status.api_key) return t('login.api_key_used')
  if (status.via_env) return t('login.signed_in_env', { var: status.via_env })
  const { who, method: how } = status
  return t(who && how ? 'login.signed_in_as_how' : who ? 'login.signed_in_as' : how ? 'login.signed_in_how' : 'login.signed_in', { who: who ?? '', how: how ?? '' })
}
