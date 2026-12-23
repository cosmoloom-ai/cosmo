import { useEffect } from 'react'
import type { PlanJob, PlanPart, PlanReview, PlanState } from '../../../../shared/plan'
import { PageHead } from '../../../app/page_head'
import { Button } from '../../../kit/button'
import { Icon } from '../../../kit/icon'
import { Menu, MenuItem } from '../../../kit/menu'
import { AgentGlyph, StatusDot, WorkingDots } from '../../../kit/status'
import { Empty, Muted } from '../../../kit/text'
import { attempt } from '../../../kit/toasts'
import { ago, t } from '../../../lib/i18n'
import { api, live, useLive, useLiveState } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { agentOf, useAgents } from '../../agents/agents'
import { openWork, saying, speaker, useMinutes, useWork } from '../../work/work'
import type { ViewProps } from '../plan'
import shared from '../plan.module.css'
import { usePlanAgent, WhoPicker } from '../who'
import { IntentPage } from './intent'
import { counted, jobText, PART_ICONS, partName, restText, reviewText, stepHint } from './names'
import styles from './overview.module.css'
import { RequirementsPage } from './requirements'
import { Start } from './start'
import { StepPage } from './step_page'
import { type Mark, nextOf, type Stop, stopOf, wayOf } from './way'

const NO_JOBS: readonly PlanJob[] = []
const NO_REVIEWS: readonly PlanReview[] = []

export interface PartProps {
  root: string
  state: PlanState
  stop: Stop
}

export const showPart = (part: PlanPart): void =>
  part === 'manifest' ? goTo({ place: 'plan', view: 'manifest' }) : part === 'tasks' ? goTo({ place: 'plan', view: 'tasks' }) : goTo({ place: 'plan', view: 'overview', item: part })
/** The list of requirements, open at this one. */
export const showRequirement = (id: string): void => goTo({ place: 'plan', view: 'overview', item: `requirements/${id}` })
export const showOverview = (): void => goTo({ place: 'plan', view: 'overview' })

/** The way from an idea to running agents: every part with where it stands, and the next one open to go on with. */
export function Overview({ root, item: shown, head }: ViewProps) {
  const [item, inside] = shown?.split('/') ?? []
  const { value: state, error } = useLiveState(live.plan.state, root)
  const jobs = useLive(live.plan.jobs, root) ?? NO_JOBS
  const reviews = useLive(live.plan.reviews, root) ?? NO_REVIEWS
  const way = state ? wayOf(state, jobs, reviews) : []
  // A step that was added a moment ago is not on the way yet: its page is there all the same.
  const step = state?.steps.find(({ id }) => id === item)
  const stop = way.find(({ part }) => part === item) ?? (step && stopOf(state!, step.id, jobs, reviews))
  const isGone = state !== undefined && item !== undefined && !stop
  useEffect(() => {
    if (isGone) showOverview()
  }, [isGone])
  if (!state) return <><PageHead>{head}</PageHead>{error && <div className={shared.empty}><Empty icon="circle-alert" title={t('plan.unreadable')} hint={error.message} /></div>}</>
  if (stop) {
    const props: PartProps = { root, state, stop }
    if (stop.part === 'intent') return <IntentPage key="intent" {...props} />
    if (stop.part === 'requirements') return <RequirementsPage key={`requirements ${inside ?? ''}`} {...props} first={inside} />
    return <StepPage key={stop.part} {...props} />
  }
  const isNew = !state.intent.trim() && !state.requirements.length && !state.interview.questions.length && !jobs.length
  return (
    <>
      <PageHead>{head}</PageHead>
      {isNew ? <Start root={root} state={state} /> : <Way root={root} state={state} way={way} />}
    </>
  )
}

function Way({ root, state, way }: { root: string; state: PlanState; way: Stop[] }) {
  useMinutes()
  const next = nextOf(way, state)
  const others = state.steps.filter(({ on }) => !on)
  return (
    <div className={shared.scroll}>
      <div className={styles.way}>
        {way.map((stop) => (
          <div key={stop.part} className={styles.stop} data-part={stop.part} data-next={stop.part === next || undefined}>
            <MarkSign mark={stop.mark} />
            {stop.part === next ? <Next root={root} state={state} stop={stop} /> : <Line state={state} stop={stop} />}
            {stop.part === 'requirements' && others.length > 0 && next !== 'requirements' && state.requirements.length > 0 && (
              <Menu trigger={<button type="button" className={styles.add}><Icon name="plus" size={13} />{t('plan.add_step')}</button>}>
                {others.map(({ id }) => <MenuItem key={id} icon={PART_ICONS[id]} hint={stepHint(id)} onClick={() => void addStep(root, id)}>{partName(id)}</MenuItem>)}
              </Menu>
            )}
          </div>
        ))}
        <AtWork root={root} />
      </div>
    </div>
  )
}

const addStep = (root: string, id: PlanState['steps'][number]['id']): Promise<unknown> => attempt(async () => {
  await api.plan.setStep(root, id, true)
  showPart(id)
})

function MarkSign({ mark }: { mark: Mark }) {
  return (
    <span className={styles.mark} data-mark={mark} role="img" aria-label={t(`plan.mark.${mark}`)}>
      {mark === 'done' && <Icon name="check" size={12} />}
      {mark === 'stale' && <Icon name="refresh-cw" size={11} />}
      {mark === 'failed' && <Icon name="x" size={12} />}
      {mark === 'working' && <WorkingDots />}
    </span>
  )
}

/** A part that needs nothing now. */
function Line({ state, stop }: { state: PlanState; stop: Stop }) {
  const agent = agentOf(useAgents(), stop.job?.agent ?? stop.review?.agent ?? '')?.name ?? ''
  const { part, mark, job, review } = stop
  const says = job ? (job.state === 'failed' ? (job.error ?? '') : jobText(job, agent)) : review ? reviewText(review) : restText(stop, state)
  return (
    <button type="button" className={styles.line} onClick={() => showPart(part)}>
      <b>{partName(part)}</b>
      <span className="cut" data-tone={mark === 'failed' ? 'err' : undefined}>{says}</span>
      {part === 'tasks' && mark === 'done' && <Progress tasks={state.tasks} />}
      <Icon name="chevron-right" size={13} />
    </button>
  )
}

export function Progress({ tasks: { todo, doing, review, done } }: { tasks: PlanState['tasks'] }) {
  const all = todo + doing + review + done
  return (
    <span className={styles.progress} role="img" aria-label={t('plan.tasks_done', { n: done, total: all })}>
      <i data-of="done" style={{ flexGrow: done }} /><i data-of="review" style={{ flexGrow: review }} /><i data-of="doing" style={{ flexGrow: doing }} /><i style={{ flexGrow: todo }} />
    </span>
  )
}

/** The part to go on with: what happens next, who does it, and the button that starts it. */
function Next({ root, state, stop }: { root: string; state: PlanState; stop: Stop }) {
  const { who } = usePlanAgent()
  const agent = agentOf(useAgents(), stop.review?.agent ?? stop.job?.agent ?? '')
  const { part, mark, job, review } = stop
  const ask = (does: Parameters<typeof api.plan.ask>[1]): void => void attempt(() => api.plan.ask(root, does, who))
  const open = <Button kind="ghost" onClick={() => showPart(part)}>{t('plan.open')}</Button>
  const card = (title: string, hint: string, foot: React.ReactNode) => (
    <article className={styles.card} data-turn={mark === 'turn' || undefined}>
      <h2>{title}</h2>
      {hint && <p>{hint}</p>}
      <footer>{foot}</footer>
    </article>
  )
  if (review) {
    return card(partName(part), `${t('plan.wrote', { agent: agent?.name ?? '' })}: ${reviewText(review)}`, <>
      <Button kind="answer" onClick={() => showPart(part)}>{t('plan.look')}</Button>
      <Button kind="ghost" onClick={() => void attempt(() => api.plan.approve(root, review.id))}>{t('plan.approve')}</Button>
    </>)
  }
  if (job) {
    return card(partName(part), job.error ?? '', <>
      <Button kind="primary" icon="rotate-ccw" onClick={() => again(root, job, ask)}>{t('plan.try_again')}</Button><WhoPicker />
      <span className="grow" /><Button kind="ghost" onClick={() => void attempt(() => api.plan.dropJob(root, job.id))}>{t('plan.dismiss')}</Button>
    </>)
  }
  if (part === 'intent') {
    const open = state.interview.questions.length
    return open
      ? card(counted('plan.questions', open), t('plan.questions_hint'), <Button kind="answer" onClick={() => showPart('intent')}>{t('plan.answer')}</Button>)
      : card(partName(part), t('plan.intent_hint'), <Button kind="primary" onClick={() => showPart('intent')}>{t('plan.write_intent')}</Button>)
  }
  if (part === 'requirements') {
    const isNew = mark === 'open'
    return card(partName(part), t(isNew ? 'plan.requirements_hint' : 'plan.stale_requirements'), <>
      <Button kind="primary" onClick={() => ask({ do: 'requirements' })}>{t(isNew ? 'plan.derive' : 'plan.update')}</Button><WhoPicker /><span className="grow" />{open}
    </>)
  }
  if (part === 'tasks') {
    const count = state.tasks.todo + state.tasks.doing + state.tasks.review + state.tasks.done
    if (count && mark === 'done') {
      return card(counted('plan.ready_tasks', state.tasks.todo), t('plan.tasks_done', { n: state.tasks.done, total: count }), <Button kind="primary" onClick={() => showPart('tasks')}>{t('plan.start_tasks')}</Button>)
    }
    const others = state.steps.filter(({ on }) => !on)
    return card(partName(part), count ? restText(stop, state) : t('plan.tasks_hint'), <>
      <Button kind="primary" onClick={() => ask({ do: 'tasks' })}>{t(count ? 'flow.cover' : 'plan.make_tasks')}</Button><WhoPicker /><span className="grow" />
      {!count && others.length === state.steps.length && (
        <Menu align="end" trigger={<Button kind="ghost">{t('plan.design_first')}</Button>}>
          {others.map(({ id }) => <MenuItem key={id} icon={PART_ICONS[id]} hint={stepHint(id)} onClick={() => void addStep(root, id)}>{partName(id)}</MenuItem>)}
        </Menu>
      )}
      {count > 0 && (state.tasks.todo > 0 ? <Button kind="ghost" onClick={() => showPart('tasks')}>{t('plan.start_tasks')}</Button> : open)}
    </>)
  }
  return card(partName(part), mark === 'stale' ? t('plan.stale_step') : stepHint(part), <><Button kind="primary" onClick={() => showPart(part)}>{t('plan.choose_what')}</Button></>)
}

/** The same thing once more; what a step or an analysis makes is chosen on its page. */
function again(root: string, { does, part, id }: PlanJob, ask: (does: { do: 'questions' | 'intent' | 'requirements' | 'tasks' }) => void): void {
  if (does !== 'step' && does !== 'analyse') return ask({ do: does })
  void attempt(() => api.plan.dropJob(root, id))
  showPart(part)
}

const SHOWN = 5

/** The agents that work on tasks of the plan now. */
function AtWork({ root }: { root: string }) {
  const runs = useLive(live.tasks.runs, root)
  const ids = new Set(Object.values(runs ?? {}).flat())
  const work = (useWork() ?? []).filter((one) => one.root === root && ids.has(one.id) && (one.group === 'turn' || one.group === 'working'))
  if (!work.length) return null
  return (
    <section className={styles.agents}>
      <h2>{t('plan.at_work')}</h2>
      {work.slice(0, SHOWN).map((one) => {
        const who = speaker(one)
        return (
          <button type="button" key={one.id} className={styles.worker} onClick={() => openWork(who)}>
            <StatusDot status={who.status} label={t(`work.status.${who.status}`)} />
            <b className="cut">{one.title}</b>
            <span className={styles.says}><AgentGlyph agent={who.agent} size={13} /><span className="cut">{saying(who)}</span></span>
            <small>{ago(who.since)}</small>
          </button>
        )
      })}
      {work.length > SHOWN && <Muted>{t('plan.more_at_work', { n: work.length - SHOWN })}</Muted>}
    </section>
  )
}
