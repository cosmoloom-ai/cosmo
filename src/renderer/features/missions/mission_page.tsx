import { type ReactNode, Suspense, lazy, useRef, useState } from 'react'
import type { MissionKey, MissionView, StepView } from '../../../shared/missions'
import { flat } from '../../../shared/work'
import type { PageProps } from '../../app/pages'
import { PageHead } from '../../app/page_head'
import { Button, IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Leaving } from '../../kit/leave'
import { Menu } from '../../kit/menu'
import { Grip } from '../../kit/split'
import { Busy } from '../../kit/status'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { compact } from '../../lib/format'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { setPrefs, usePrefs } from '../../lib/prefs'
import { agentOf, useAgents } from '../agents/agents'
import { useWork } from '../work/work'
import { Decisions } from './decisions'
import { MissionMenu } from './mission_menu'
import styles from './missions.module.css'
import { Adjust, PlanOptions, Problems } from './plan_options'
import { StepPanel } from './step_panel'
import { Steps } from './steps'
import { firstAgents, stateText } from './words'

const Changes = lazy(() => import('../review/changes').then(({ Changes: View }) => ({ default: View })))

/** One goal that several agents reach: its plan while it waits for the user's yes, then every step with where it is, and what waits for the user. */
export default function MissionPage({ workspace: { root }, page: { id } }: PageProps<'mission'>) {
  const mission = useLive(live.missions.one, { root, id })
  if (mission === undefined) return <PageHead />
  if (!mission) return <><PageHead title={t('place.task')} /><Empty icon="inbox" title={t('missions.gone')} hint={t('task.gone_hint')}><Button onClick={() => goTo({ place: 'home', view: 'now' })}>{t('place.home')}</Button></Empty></>
  return <Mission key={id} mission={mission} />
}

/** What stands beside the steps. */
type Beside = { step: string } | 'changes' | null

function Mission({ mission }: { mission: MissionView }) {
  const { root, id, state, title, branch, place, steps, planning, planner, spent } = mission
  const key: MissionKey = { root, id }
  const [beside, setBeside] = useState<Beside>(null)
  const [busy, setBusy] = useState(false)
  const helpers = flat(useWork()?.find((one) => one.id === id && one.root === root)?.helpers ?? [])
  const isAsking = helpers.some(({ status }) => status === 'waiting')
  const step = beside !== null && beside !== 'changes' ? steps.find((one) => one.id === beside.step) : undefined
  const start = async (): Promise<void> => {
    setBusy(true)
    await attempt(() => api.missions.start(key))
    setBusy(false)
  }
  const agents = firstAgents(mission)
  const canStart = state === 'plan' && steps.length > 0 && !planning
  const toggle = (id: string): void => setBeside((now) => (now !== null && now !== 'changes' && now.step === id ? null : { step: id }))
  return (
    <div className={styles.page} onKeyDown={(event) => { if (event.key === 'Escape' && beside && !event.defaultPrevented) setBeside(null) }}>
      <PageHead
        title={title}
        controls={<>
          {place && state !== 'plan' && <button type="button" className={styles.toggle} aria-pressed={beside === 'changes'} onClick={() => setBeside((now) => (now === 'changes' ? null : 'changes'))}>{t('missions.changes')}</button>}
          {canStart && <Button kind="primary" icon="play" disabled={busy || mission.problems.some(({ blocks }) => blocks)} onClick={() => void start()}>{agents === 1 ? t('missions.start_one') : t('missions.start', { n: agents })}</Button>}
          <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('task.more')} />}><MissionMenu mission={mission} /></Menu>
        </>}
      >
        <span className={styles.state} data-turn={isAsking || (mission.questions.length > 0 && !planning) || undefined}>{stateText(mission)}</span>
        {state !== 'plan' && <span className={styles.branch}><Icon name="git-branch" size={13} /><span className="cut" data-tip={branch} data-tip-when="cut">{branch}</span></span>}
        {spent > 0 && <span className={styles.spent} data-tip={t('missions.used_tip')}>{t('missions.used', { n: compact(spent) })}</span>}
      </PageHead>
      <Sides
        right={step ? <StepPanel key={step.id} mission={mission} step={step} onClose={() => setBeside(null)} /> : beside === 'changes' && place && (
          <Suspense><Changes root={root} cwd={place} run={null} onClose={() => setBeside(null)} /></Suspense>
        )}
      >
        <div className={styles.column}>
          <Goal text={mission.goal} />
          {planning && steps.length === 0 && <Planning mission={mission} />}
          <Decisions mission={mission} helpers={helpers} onChanges={() => setBeside('changes')} />
          {state === 'plan' && steps.length > 0 && <PlanOptions mission={mission} />}
          {state === 'plan' && <Problems mission={mission} />}
          <Steps mission={mission} helpers={helpers} open={step?.id ?? null} onOpen={toggle} />
          {canStart && <AddStep mission={key} onMade={(made) => setBeside({ step: made })} />}
          {state === 'plan' && steps.length > 0 && planner && <Adjust mission={key} planner={planner} planning={planning} />}
        </div>
      </Sides>
    </div>
  )
}

function AddStep({ mission, onMade }: { mission: MissionKey; onMade: (step: StepView['id']) => void }) {
  const add = async (): Promise<void> => {
    const made = await attempt(() => api.missions.addStep(mission))
    if (made) onMade(made)
  }
  return <Button kind="ghost" icon="plus" className={styles.add} onClick={() => void add()}>{t('missions.add_step')}</Button>
}

/** What the user asked for, in at most three lines until they want all of it. */
function Goal({ text }: { text: string }) {
  const [all, setAll] = useState(false)
  const isLong = text.length > 280 || text.split('\n').length > 3
  return (
    <div className={styles.goal}>
      <p className="selectable" data-all={all || !isLong || undefined}>{text}</p>
      {isLong && <button type="button" aria-expanded={all} onClick={() => setAll(!all)}>{t(all ? 'missions.less' : 'missions.more')}</button>}
    </div>
  )
}

/** Nothing to see yet but who is at it. */
function Planning({ mission: { root, seat, planner } }: { mission: MissionView }) {
  const name = agentOf(useAgents(), seat.agent)?.name ?? seat.agent
  return (
    <div className={styles.planning}>
      <div><Busy>{t('missions.planning', { agent: name })}</Busy><p>{t('missions.planning_hint')}</p></div>
      {planner && <Button onClick={() => goTo({ place: 'task', run: planner }, root)}>{t('missions.watch')}</Button>}
    </div>
  )
}

/** The steps, and what was opened beside them; the line between them moves. In a narrow window it takes their place. */
function Sides({ children, right }: { children: ReactNode; right: ReactNode }) {
  const width = usePrefs((prefs) => prefs.changes_width)
  const box = useRef<HTMLDivElement>(null)
  const start = useRef(0)
  const share = (): number => Number.parseFloat(box.current!.style.getPropertyValue('--panel'))
  return (
    <div ref={box} className={styles.split} style={{ ['--panel' as string]: `${width}%` }}>
      <div className={styles.scroll}>{children}</div>
      {right && (
        <>
          <Grip
            orientation="vertical" label={t('missions.panel_width')} onStart={() => void (start.current = share())}
            onDrag={(delta) => box.current!.style.setProperty('--panel', `${Math.min(70, Math.max(28, start.current - (delta / box.current!.clientWidth) * 100))}%`)}
            onEnd={() => void setPrefs({ changes_width: Math.round(share()) })} onDoubleClick={() => void setPrefs({ changes_width: 46 })}
          />
          <Leaving className={styles.panel}>{right}</Leaving>
        </>
      )}
    </div>
  )
}
