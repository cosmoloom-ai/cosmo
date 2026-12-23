import type { MissionView, StepView } from '../../../shared/missions'
import type { Work } from '../../../shared/work'
import { Icon } from '../../kit/icon'
import { AgentGlyph, StatusDot } from '../../kit/status'
import { compact } from '../../lib/format'
import { t } from '../../lib/i18n'
import { usePrefs } from '../../lib/prefs'
import { agentOf, choiceText, useAgents } from '../agents/agents'
import { saying } from '../work/work'
import styles from './missions.module.css'
import { checksText, firstLine, hasFailed, stepStatus, stepText } from './words'

interface StepsProps {
  mission: MissionView
  /** The sessions that work on it now. */
  helpers: Work[]
  /** The step that is open beside the list. */
  open: string | null
  onOpen: (step: string) => void
}

/** The steps in the order they can run; what can run at the same time stands together. */
export function Steps({ mission, helpers, open, onOpen }: StepsProps) {
  const stages = [...Map.groupBy(mission.steps, ({ wave }) => wave)].sort(([a], [b]) => a - b)
  return stages.map(([wave, steps]) => (
    <section key={wave} className={styles.stage} aria-label={t('missions.stage', { n: wave + 1 })}>
      {stages.length > 1 && <h2>{t('missions.stage', { n: wave + 1 })}{steps.length > 1 && <span>{t('missions.stage_side', { n: steps.length })}</span>}</h2>}
      {steps.map((step) => <Row key={step.id} mission={mission} step={step} helpers={helpers} on={open === step.id} onOpen={() => onOpen(step.id)} />)}
    </section>
  ))
}

function Row({ mission, step, helpers, on, onOpen }: { mission: MissionView; step: StepView; helpers: Work[]; on: boolean; onOpen: () => void }) {
  const symbols = usePrefs((prefs) => prefs.sidebar.status_symbols)
  const isPlan = mission.state === 'plan'
  const helper = helperOf(step, helpers)
  const tokens = step.attempts.reduce((sum, attempt) => sum + attempt.tokens, 0)
  const blocked = isPlan && mission.problems.some(({ blocks, steps }) => blocks && steps.includes(step.id))
  return (
    <button type="button" className={styles.step} data-state={step.state} aria-expanded={on} onClick={onOpen}>
      {isPlan ? <Icon name={blocked ? 'circle-alert' : 'circle-dashed'} size={14} className={blocked ? styles.blocked : styles.open} /> : <StatusDot status={helper?.status === 'waiting' ? 'waiting' : stepStatus(step)} symbols={symbols} label={stepText(step, mission.steps)} />}
      <span className={styles.what}>
        <b className="cut">{step.title || step.id}</b>
        {isPlan ? <Who mission={mission} step={step} /> : <Now mission={mission} step={step} helper={helper} />}
      </span>
      {tokens > 0 && <small>{compact(tokens)}</small>}
      <Icon name="chevron-right" size={13} className={styles.more} />
    </button>
  )
}

/** In the plan: who will do it, and what will test it. */
function Who({ mission, step }: { mission: MissionView; step: StepView }) {
  const list = useAgents()
  const seats = step.seats.length ? step.seats : [mission.seat]
  const [seat] = seats
  const says = seats.length > 1 ? t('missions.race', { n: seats.length }) : `${agentOf(list, seat!.agent)?.name ?? seat!.agent} · ${choiceText(agentOf(list, seat!.agent), seat!)}`
  return (
    <span className={styles.now}>
      {seats.map(({ agent }, i) => <AgentGlyph key={i} agent={agent} size={13} />)}
      <span className="cut">{[says, step.checks.join(', ')].filter(Boolean).join(' · ')}</span>
      {step.checks.length === 0 && <em>{t('missions.problem.no_checks')}</em>}
    </span>
  )
}

/** The session that is at a step now: its reviewer's while it is being reviewed. */
function helperOf({ attempts }: StepView, helpers: Work[]): Work | undefined {
  const last = attempts.at(-1)
  return last && helpers.find(({ id }) => id === (last.phase === 'reviewing' ? last.review_run : last.run))
}

/** Once it runs: what its agent is at, or what came of it. */
function Now({ mission, step, helper }: { mission: MissionView; step: StepView; helper: Work | undefined }) {
  const last = step.attempts.at(-1)
  // An agent that asks for a permission is the first thing to know.
  const isAsking = helper?.status === 'waiting'
  const isActive = step.state === 'working' || step.state === 'reviewing'
  const says = isAsking || (isActive && helper?.now) ? saying(helper!) : null
  const text = stepText(step, mission.steps)
  const more = says ?? (step.state === 'done' ? firstLine(step.attempts.findLast(({ phase }) => phase === 'merged')?.report ?? '') : step.state === 'stuck' && last ? (hasFailed(last) ? checksText(last) : firstLine(last.why ?? '')) : null)
  return (
    <span className={styles.now} data-asks={isAsking || undefined}>
      {isActive && last && <AgentGlyph agent={(last.phase === 'reviewing' && mission.reviewer ? mission.reviewer : last.seat).agent} size={13} />}
      <span className="cut">{[isAsking ? null : text, more].filter(Boolean).join(' · ')}</span>
    </span>
  )
}
