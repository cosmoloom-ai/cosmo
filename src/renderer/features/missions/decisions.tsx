import { type ReactNode, useState } from 'react'
import type { AgentChoice } from '../../../shared/agents'
import type { AttemptView, MissionKey, MissionView, StepView } from '../../../shared/missions'
import type { Work } from '../../../shared/work'
import { Button } from '../../kit/button'
import { confirm } from '../../kit/confirm'
import { TextArea } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Markdown } from '../../kit/markdown'
import { AgentGlyph, StatusDot } from '../../kit/status'
import { attempt, toast } from '../../kit/toasts'
import { compact } from '../../lib/format'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { agentOf, useAgents } from '../agents/agents'
import { AgentPicker } from '../agents/picker'
import { PullForm } from '../review/pull_form'
import { answerByKey, AskAnswers, AskText } from '../work/asks'
import { isDecision } from '../work/work'
import styles from './missions.module.css'
import { Checks } from './step_panel'
import { checksText, hasFailed } from './words'

/** Everything that waits for the user, each with what it takes to decide it here; and at the end, where the result goes. */
export function Decisions({ mission, helpers, onChanges }: { mission: MissionView; helpers: Work[]; onChanges: () => void }) {
  // An agent that waits stands still: its question comes first.
  const asked = helpers.filter(({ status }) => status === 'waiting').map((helper): ReactNode => <Asks key={helper.id} helper={helper} />)
  const decisions = mission.planning ? [] : mission.questions.flatMap(({ kind, step: id }): ReactNode[] => {
    const step = mission.steps.find((one) => one.id === id)
    if (kind === 'choose' && step) return [<Choose key={`choose ${id}`} mission={mission} step={step} />]
    if (kind === 'stuck' && step) return [<Stuck key={`stuck ${id}`} mission={mission} step={step} />]
    if (kind === 'budget') return [<Budget key="budget" mission={mission} />]
    if (kind === 'trouble') return [<Trouble key="trouble" mission={mission} />]
    return []
  })
  const cards = [...asked, ...decisions]
  if (mission.state === 'done') cards.push(<Done key="done" mission={mission} onChanges={onChanges} />)
  return cards.length > 0 && <div className={styles.cards}>{cards}</div>
}

/** A button's work: one at a time. */
function useOnce(): [busy: boolean, once: (work: () => Promise<unknown>) => void] {
  const [busy, setBusy] = useState(false)
  return [busy, (work) => {
    setBusy(true)
    void attempt(work).finally(() => setBusy(false))
  }]
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <article className={styles.card} aria-label={title}><header><StatusDot status="waiting" /><b>{title}</b></header>{children}</article>
}

/** What one of its agents asks. */
function Asks({ helper }: { helper: Work }) {
  const [ask] = helper.asks
  return (
    <article className={styles.card} tabIndex={0} aria-label={helper.title} onKeyDown={(event) => answerByKey(event, helper, ask)}>
      <header><StatusDot status="waiting" /><b>{helper.title}</b></header>
      {ask ? <AskText work={helper} ask={ask} /> : <p>{t('ask.on_screen')}</p>}
      <footer>
        {ask && <AskAnswers work={helper} ask={ask} small keys />}
        {(!ask || isDecision(ask)) && <span className="grow" />}
        <Button small kind="ghost" onClick={() => goTo({ place: 'task', run: helper.id }, helper.root)}>{t('missions.open_agent')}</Button>
      </footer>
    </article>
  )
}

/** The results of a step that passed: the user takes one, or says what should be different. */
function Choose({ mission, step }: { mission: MissionView; step: StepView }) {
  const results = step.attempts.filter(({ phase }) => phase === 'passed')
  return (
    <Card title={t(results.length > 1 ? 'missions.ask.choose' : 'missions.ask.choose_one', { step: step.title })}>
      <div className={styles.results} data-many={results.length > 1 || undefined}>{results.map((result) => <Result key={result.id} mission={mission} result={result} />)}</div>
    </Card>
  )
}

function Result({ mission: { root, id }, result }: { mission: MissionKey; result: AttemptView }) {
  const [note, setNote] = useState<string | null>(null)
  const [busy, once] = useOnce()
  const list = useAgents()
  const checks = checksText(result)
  const send = (): void => {
    if (note?.trim()) once(() => api.missions.revise({ root, id }, result.id, note.trim()))
  }
  return (
    <div className={styles.result}>
      <div className={styles.by}><AgentGlyph agent={result.seat.agent} size={14} /><span>{agentOf(list, result.seat.agent)?.name ?? result.seat.agent}</span>{checks && <span className={styles.passed}><Icon name="check" size={12} />{checks}</span>}<small>{result.tokens > 0 && t('missions.used', { n: compact(result.tokens) })}</small></div>
      <div className={styles.report}><Markdown text={result.report} /></div>
      {note !== null && <TextArea autoFocus rows={2} value={note} onChange={setNote} onEnter={send} onEscape={() => setNote(null)} placeholder={t('missions.changes_what')} aria-label={t('missions.changes_what')} />}
      <footer>
        {note === null
          ? <><Button small kind="answer" disabled={busy} onClick={() => once(() => api.missions.accept({ root, id }, result.id))}>{t('missions.take')}</Button><Button small kind="ghost" onClick={() => setNote('')}>{t('missions.changes_wanted')}</Button></>
          : <><Button small kind="answer" disabled={busy || !note.trim()} onClick={send}>{t('missions.changes_send')}</Button><Button small kind="ghost" onClick={() => setNote(null)}>{t('common.cancel')}</Button></>}
        <span className="grow" />
        {result.run && <Button small kind="ghost" onClick={() => goTo({ place: 'task', run: result.run! }, root)}>{t('missions.open_agent')}</Button>}
      </footer>
    </div>
  )
}

/** All tries were used up. */
function Stuck({ mission, step }: { mission: MissionView; step: StepView }) {
  const key: MissionKey = { root: mission.root, id: mission.id }
  const last = step.attempts.at(-1)
  const [note, setNote] = useState('')
  const [who, setWho] = useState<AgentChoice | null>(null)
  const [busy, once] = useOnce()
  const drop = (): void => confirm({ title: t('missions.drop_title', { step: step.title }), text: t('missions.drop_text'), action: t('missions.drop'), run: async () => void (await attempt(() => api.missions.drop(key, step.id))) })
  return (
    <Card title={t('missions.ask.stuck', { step: step.title })}>
      {last && hasFailed(last) ? <Checks attempt={last} /> : last?.why && <pre className={styles.why}>{last.why}</pre>}
      <TextArea rows={2} value={note} onChange={setNote} placeholder={t('missions.stuck_hint')} aria-label={t('missions.stuck_hint')} />
      <footer>
        <Button small kind="answer" disabled={busy} onClick={() => once(() => api.missions.retry(key, step.id, note.trim(), who ?? undefined))}>{t(who ? 'missions.try_with' : 'missions.try_again')}</Button>
        <div className={styles.other}><AgentPicker value={who ?? last?.seat ?? mission.seat} onChange={setWho} /></div>
        <span className="grow" />
        <Button small kind="ghost" onClick={drop}>{t('missions.drop')}</Button>
      </footer>
    </Card>
  )
}

function Budget({ mission: { root, id, spent, limits } }: { mission: MissionView }) {
  const [busy, once] = useOnce()
  const limit = limits.tokens ?? 0
  const allow = (tokens: number | null): void => once(() => api.missions.resume({ root, id }, tokens))
  return (
    <Card title={t('missions.ask.budget', { used: compact(spent), limit: compact(limit) })}>
      <p>{t('missions.ask.budget_hint')}</p>
      <footer>
        <Button small kind="answer" disabled={busy} onClick={() => allow(Math.max(limit, spent) + limit)}>{t('missions.budget_more', { n: compact(limit) })}</Button>
        <Button small kind="ghost" disabled={busy} onClick={() => allow(null)}>{t('missions.budget_none')}</Button>
      </footer>
    </Card>
  )
}

/** Something Cosmo could not do, or a planner that came to nothing. */
function Trouble({ mission: { root, id, trouble, planner, state } }: { mission: MissionView }) {
  const [busy, once] = useOnce()
  const isPlan = state === 'plan'
  return (
    <Card title={t(isPlan ? 'missions.no_plan' : 'missions.ask.trouble')}>
      <pre className={styles.why}>{trouble}</pre>
      <footer>
        <Button small kind="answer" disabled={busy} onClick={() => once(() => (isPlan ? api.missions.replan({ root, id }) : api.missions.resume({ root, id })))}>{t(isPlan ? 'missions.plan_again' : 'missions.go_on')}</Button>
        <span className="grow" />
        {isPlan && planner && <Button small kind="ghost" onClick={() => goTo({ place: 'task', run: planner }, root)}>{t('missions.open_agent')}</Button>}
      </footer>
    </Card>
  )
}

/** All is merged into its own branch; where it goes from there is up to the user. */
function Done({ mission: { root, id, steps, branch, base, place, delivered }, onChanges }: { mission: MissionView; onChanges: () => void }) {
  const [busy, once] = useOnce()
  const [pull, setPull] = useState(false)
  const n = steps.filter(({ state }) => state === 'done').length
  const title = delivered ? t('missions.delivered', { base }) : n === 1 ? t('missions.done_one') : t('missions.done', { n })
  const deliver = (): void => once(async () => {
    await api.missions.deliver({ root, id })
    toast({ title: t('missions.delivered_toast', { base }), tone: 'ok' })
  })
  return (
    <article className={styles.card} aria-label={title}>
      <header><StatusDot status="done" /><b>{title}</b></header>
      {!delivered && <p>{t('missions.done_hint', { branch, base })}</p>}
      <footer>
        {!delivered && <Button small kind="primary" icon="git-merge" disabled={busy} onClick={deliver}>{t('missions.deliver', { base })}</Button>}
        {!delivered && place && <Button small icon="git-pull-request" onClick={() => setPull(true)}>{t('missions.open_pr')}</Button>}
        {place && <Button small kind="ghost" onClick={onChanges}>{t('missions.changes')}</Button>}
      </footer>
      {pull && place && <PullForm at={{ root, cwd: place }} onClose={() => setPull(false)} />}
    </article>
  )
}
