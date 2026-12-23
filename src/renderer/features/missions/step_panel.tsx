import { type ReactNode, useState } from 'react'
import type { AgentChoice } from '../../../shared/agents'
import type { AttemptView, MissionView, StepPatch, StepView } from '../../../shared/missions'
import { Button, IconButton } from '../../kit/button'
import { CheckBox } from '../../kit/choice'
import { Field, Labelled, TextArea } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Markdown } from '../../kit/markdown'
import { AgentGlyph } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { compact } from '../../lib/format'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { agentOf, choiceText, useAgents } from '../agents/agents'
import { AgentPicker } from '../agents/picker'
import styles from './missions.module.css'
import { checksText, stepText, titleOf } from './words'

interface PanelProps {
  mission: MissionView
  step: StepView
  onClose: () => void
}

/** One step: in the plan everything about it can be changed; once it runs, what was tried and what came of it. */
export function StepPanel({ mission, step, onClose }: PanelProps) {
  const isPlan = mission.state === 'plan'
  return (
    <section className={styles.detail} aria-label={step.title}>
      <header>
        <b className="cut">{step.title || step.id}</b>
        {!isPlan && <span className={styles.state} data-turn={step.state === 'choose' || step.state === 'stuck' || undefined}>{step.state === 'waiting' ? t('missions.step.ready') : stepText(step, mission.steps)}</span>}
        <span className="grow" />
        {isPlan && <IconButton icon="trash" tip={t('missions.remove_step')} onClick={() => void attempt(async () => { await api.missions.removeStep({ root: mission.root, id: mission.id }, step.id); onClose() })} />}
        <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
      </header>
      <div className={styles.about}>{isPlan ? <Form mission={mission} step={step} /> : <Result mission={mission} step={step} />}</div>
    </section>
  )
}

const lines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean)
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** What the user typed is put down when they leave the field. */
function Form({ mission, step }: Pick<PanelProps, 'mission' | 'step'>) {
  const change = (patch: StepPatch): void => void attempt(() => api.missions.changeStep({ root: mission.root, id: mission.id }, step.id, patch))
  const others = mission.steps.filter(({ id }) => id !== step.id)
  return (
    <>
      <Typed label={t('missions.title')} value={step.title} one onDone={(title) => title && change({ title })} />
      <Typed label={t('missions.brief')} hint={t(others.length > 0 ? 'missions.brief_hint' : 'missions.brief_alone_hint')} value={step.brief} rows={8} onDone={(brief) => change({ brief })} />
      <Labelled label={t('missions.who_step')}><Who mission={mission} step={step} onChange={(who) => change({ who })} /></Labelled>
      <Typed label={t('missions.checks')} hint={t('missions.checks_hint')} code value={step.checks.join('\n')} rows={2} onDone={(text) => !same(lines(text), step.checks) && change({ checks: lines(text) })} />
      <Typed label={t('missions.owns')} hint={t('missions.owns_hint')} code value={step.owns.join('\n')} rows={2} onDone={(text) => !same(lines(text), step.owns) && change({ owns: lines(text) })} />
      {others.length > 0 && (
        <div role="group" aria-label={t('missions.needs')} className={styles.needs}>
          <span>{t('missions.needs')}</span>
          {others.map(({ id, title }) => <CheckBox key={id} on={step.needs.includes(id)} onChange={(on) => change({ needs: on ? [...step.needs, id] : step.needs.filter((need) => need !== id) })}>{title || id}</CheckBox>)}
        </div>
      )}
    </>
  )
}

/** A text of the plan. While the user is in it, what comes from elsewhere does not take it away. */
function Typed({ label, hint, value, one, code, rows, onDone }: { label: string; hint?: string; value: string; one?: boolean; code?: boolean; rows?: number; onDone: (text: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null)
  const leave = (): void => {
    if (typed !== null && typed.trim() !== value) onDone(typed.trim())
    setTyped(null)
  }
  const props = { value: typed ?? value, onChange: setTyped, onBlur: leave }
  return <Labelled label={label} hint={hint}>{one ? <Field {...props} onEnter={(event) => (event.target as HTMLElement).blur()} /> : <TextArea {...props} rows={rows} className={code ? styles.code : undefined} />}</Labelled>
}

/** Nobody named: whoever does the rest. More than one: they race. */
function Who({ mission, step, onChange }: { mission: MissionView; step: StepView; onChange: (who: AgentChoice[]) => void }) {
  const { seats } = step
  if (seats.length === 0) return <div className={styles.seats}><span>{t('missions.who_default')}</span><Button small kind="ghost" onClick={() => onChange([mission.seat])}>{t('missions.who_other')}</Button></div>
  return (
    <div className={styles.seats}>
      {seats.map((seat, i) => (
        <span key={i}>
          <AgentPicker value={seat} onChange={(next) => onChange(seats.with(i, { ...seat, ...next }))} />
          <IconButton icon="x" size={24} tip={t('missions.who_remove')} onClick={() => onChange(seats.toSpliced(i, 1))} />
        </span>
      ))}
      <IconButton icon="plus" size={26} tip={t('missions.who_race')} onClick={() => onChange([...seats, seats.at(-1)!])} />
    </div>
  )
}

function Result({ mission, step }: Pick<PanelProps, 'mission' | 'step'>) {
  return (
    <>
      {step.attempts.toReversed().map((attempt) => <Attempt key={attempt.id} mission={mission} attempt={attempt} many={step.attempts.length > 1} />)}
      {step.brief.trim() && <Part title={t('missions.brief')}><Markdown text={step.brief} /></Part>}
      <Part title={t('missions.checks')}>{step.checks.length ? <pre>{step.checks.join('\n')}</pre> : t('missions.checks_none')}</Part>
      <Part title={t('missions.owns')}>{step.owns.length ? <pre>{step.owns.join('\n')}</pre> : t('missions.owns_any')}</Part>
      <Part title={t('missions.needs')}>{step.needs.length ? step.needs.map((need) => titleOf(mission.steps, need)).join(', ') : t('missions.needs_none')}</Part>
    </>
  )
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => <section className={styles.part}><h3>{title}</h3><div className="selectable">{children}</div></section>

/** One agent's try: what it said, what the checks said, and the way to its talk. */
function Attempt({ mission: { root }, attempt, many }: { mission: MissionView; attempt: AttemptView; many: boolean }) {
  const { seat, phase, report, results, why, run, review_run, tokens, round } = attempt
  const agent = agentOf(useAgents(), seat.agent)
  const talk = (to: string) => () => goTo({ place: 'task', run: to }, root)
  return (
    <article className={styles.attempt} data-phase={phase}>
      <header>
        <AgentGlyph agent={seat.agent} size={14} /><b>{agent?.name ?? seat.agent}</b><small className="cut">{choiceText(agent, seat)}</small>
        <span className="grow" />
        <small>{[many && t('missions.attempt', { n: round }), t(`missions.phase.${phase}`), tokens > 0 && compact(tokens)].filter(Boolean).join(' · ')}</small>
      </header>
      {report && <div className="selectable"><Markdown text={report} /></div>}
      {why && !results.some(({ ok }) => !ok) && !(report && why.includes(report)) && <pre className={styles.why}>{why}</pre>}
      {results.length > 0 && <Checks attempt={attempt} />}
      {(run || review_run) && <footer>{run && <Button small onClick={talk(run)}>{t('missions.open_agent')}</Button>}{review_run && <Button small kind="ghost" onClick={talk(review_run)}>{t('missions.open_reviewer')}</Button>}</footer>}
    </article>
  )
}

/** Those that passed are one line until they are wanted; what a failed one printed is there at once. */
export function Checks({ attempt }: { attempt: AttemptView }) {
  const failed = attempt.results.some(({ ok }) => !ok)
  return (
    <details className={styles.checks} open={failed}>
      <summary><Icon name={failed ? 'x' : 'check'} size={13} />{checksText(attempt)}</summary>
      {attempt.results.map(({ command, ok, output }, i) => (
        <div key={i} data-ok={ok}><code>{command}</code>{output && !ok && <pre className="selectable">{output}</pre>}</div>
      ))}
    </details>
  )
}
