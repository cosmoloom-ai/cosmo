import { create } from 'zustand'
import type { AgentChoice } from '../../../shared/agents'
import type { PlanAgent } from '../../../shared/plan'
import { Icon } from '../../kit/icon'
import { AgentGlyph } from '../../kit/status'
import { t } from '../../lib/i18n'
import { agentOf, modelText, startChoice, useAgents } from '../agents/agents'
import { AgentPicker } from '../agents/picker'
import styles from './plan.module.css'

/** Who does the next step of the plan; null: the default agent. It stays for the steps after it. */
const useChosen = create<{ choice: AgentChoice | null }>(() => ({ choice: null }))

/** The agent that works on the plan, for `api.plan.ask` and the like. */
export function usePlanAgent(): { choice: AgentChoice | null; who: PlanAgent; name: string } {
  const list = useAgents()
  const chosen = useChosen((state) => state.choice)
  const agent = agentOf(list, chosen?.agent ?? list?.default_agent ?? '')
  const choice = chosen ?? (agent ? startChoice(agent) : null)
  return { choice, who: choice && { agent: choice.agent, model: choice.model }, name: agent?.name ?? '' }
}

/** Beside a button that starts an agent: who it will be. */
export function WhoPicker() {
  const { choice, name } = usePlanAgent()
  const agent = agentOf(useAgents(), choice?.agent ?? '')
  if (!choice) return null
  return (
    <AgentPicker
      value={choice} onChange={(next) => useChosen.setState({ choice: next })}
      trigger={
        <button type="button" className={styles.who} data-tip={t('plan.who')} aria-label={`${t('plan.who')}: ${name}`}>
          <AgentGlyph agent={choice.agent} name={name} size={16} /><span className="cut">{name}</span><small className="cut">{modelText(agent, choice.model)}</small><Icon name="chevron-down" size={12} />
        </button>
      }
    />
  )
}
