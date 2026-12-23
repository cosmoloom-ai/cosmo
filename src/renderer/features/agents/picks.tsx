import type { Effort, Permission } from '../../../core/providers'
import { type AgentInfo, effortsOf } from '../../../shared/agents'
import { Select } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { t } from '../../lib/i18n'
import { effortChoiceText, modelText, PERMISSION_ICONS, permissionHint, permissionsFor, permissionText } from './agents'

/** One choice of an agent each, for where the agent itself is settled: under a chat, in the settings. All of `AgentPicker` in single menus. */
interface PickProps<T> {
  agent: AgentInfo
  value: T
  onChange: (value: T) => void
  /** Text only, without a box. */
  bare?: boolean
  disabled?: boolean
}

export function ModelPick({ agent, value, onChange, logo, ...rest }: PickProps<string> & { logo?: boolean }) {
  const ids = agent.models.map(({ id }) => id)
  const all = ['default', ...(value !== 'default' && !ids.includes(value) ? [value] : []), ...ids]
  return (
    <Select
      {...rest} name={t('picker.model')} value={value} disabled={rest.disabled || !agent.takes_model} onChange={onChange}
      options={all.map((id) => ({ value: id, label: modelText(agent, id), ...(logo && { lead: <AgentGlyph agent={agent.id} name={agent.name} size={16} /> }) }))}
    />
  )
}

/** Not drawn for a model that takes no effort. */
export function EffortPick({ agent, model, value, onChange, ...rest }: PickProps<Effort> & { model: string }) {
  const efforts = effortsOf(agent, model)
  return efforts.length > 0 && <Select {...rest} name={t('picker.effort')} value={value} onChange={onChange} options={efforts.map((effort) => ({ value: effort, label: effortChoiceText(agent, model, effort) }))} />
}

export const PermissionPick = ({ agent, value, onChange, member = false, ...rest }: PickProps<Permission> & { member?: boolean }) => (
  <Select {...rest} name={t('picker.permission')} value={value} onChange={onChange} options={permissionsFor(member).map((permission) => ({ value: permission, label: permissionText(permission), hint: permissionHint(agent, permission), icon: PERMISSION_ICONS[permission] }))} />
)
