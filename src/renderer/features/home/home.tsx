import type { ReactNode } from 'react'
import type { Ask, Work, WorkGroup } from '../../../shared/work'
import { flat, speaker, whoWaits } from '../../../shared/work'
import type { PageProps } from '../../app/pages'
import { laterView, PageHead } from '../../app/page_head'
import { Segments } from '../../kit/choice'
import { Button } from '../../kit/button'
import { useGlide } from '../../kit/glide'
import { AgentGlyph, StatusDot } from '../../kit/status'
import { runCommand } from '../../lib/commands'
import { ago, counted, t } from '../../lib/i18n'
import { goTo, type HomeView } from '../../lib/nav'
import { usePrefs } from '../../lib/prefs'
import { answerByKey, AskAnswers, AskText } from '../work/asks'
import { inGroup, isDecision, openWork, saying, useMinutes, useWork } from '../work/work'
import { useWorkspaces } from '../workspaces/workspaces'
import styles from './home.module.css'

const Activity = laterView(() => import('../activity/activity'))
const Automations = laterView(() => import('../automations/automations'))
const Board = laterView(() => import('../board/board'))
const Databases = laterView(() => import('../databases/databases'))
const History = laterView(() => import('../history/history'))
const ProjectUsage = laterView(() => import('../usage/project_usage'))
const VIEWS: readonly HomeView[] = ['now', 'board', 'activity', 'history', 'automations', 'usage', 'database']

/** Home: what matters now, the worktrees by their status, what happened, old conversations, what happens by itself, what the agents used, and what Cosmo keeps. */
export function Home({ workspace: { root }, page: { view } }: PageProps<'home'>) {
  const head = <Segments label={t('place.home')} value={view} onChange={(next) => goTo({ place: 'home', view: next })} items={VIEWS.map((value) => ({ value, label: t(`home.view.${value}`) }))} />
  if (view === 'now') return <Now head={head} />
  if (view === 'board') return <Board head={head} root={root} />
  if (view === 'activity') return <Activity head={head} />
  if (view === 'usage') return <ProjectUsage head={head} root={root} />
  if (view === 'database') return <Databases key={root} head={head} root={root} />
  return view === 'history' ? <History head={head} root={root} /> : <Automations head={head} root={root} />
}

/** Who waits for the user, what is going on and what came out of it, over all open projects. */
function Now({ head }: { head: ReactNode }) {
  const work = useWork()
  const open = useWorkspaces()?.open ?? []
  const rows = useGlide<HTMLDivElement>('now')
  useMinutes()
  if (!work) return <PageHead>{head}</PageHead>
  const project = ({ root }: Work): string | undefined => (open.length > 1 ? open.find((one) => one.root === root)?.name : undefined)
  const running = flat(work).filter(({ live }) => live).length
  const waiting = whoWaits(work)
  const [working, review] = [inGroup(work, 'working'), inGroup(work, 'review')]
  const [title, hint] = headline(waiting.length, working.length, review.length)
  const isQuiet = waiting.length + working.length + review.length === 0
  return (
    <>
      <PageHead controls={running > 1 && <Button small kind="ghost" icon="send" onClick={() => runCommand('agents.message')}>{t('hub.tell_all')}</Button>}>{head}</PageHead>
      <div className={styles.scroll}>
        <div ref={rows} className={styles.home}>
          <h1>{title}</h1>
          <p>{hint}</p>
          {waiting.length > 0 && <div className={styles.cards}>{waiting.map((one) => <Card key={`${one.root} ${one.id}`} work={one} ask={one.asks[0]} project={project(one)} />)}</div>}
          <Lines name="working" work={working} project={project} />
          <Lines name="review" work={review} project={project} />
          {isQuiet && <div className={styles.start}><Button kind="primary" icon="plus" onClick={() => runCommand('task.new')}>{t('work.new')}</Button></div>}
        </div>
      </div>
    </>
  )
}

/** The first thing that matters as the title, the rest under it. */
function headline(waiting: number, working: number, review: number): [title: string, hint: string] {
  const alsoReview = review ? counted('home.also_review', review) : ''
  if (waiting) return [counted('home.turn', waiting), [working ? counted('home.also_working', working) : '', alsoReview].filter(Boolean).join(' ')]
  if (working) return [counted('home.working', working), [t('home.go_on'), alsoReview].filter(Boolean).join(' ')]
  if (review) return [counted('home.review', review), t('home.go_on')]
  return [t('home.quiet'), t('home.quiet_hint')]
}

/** What an agent asks, with everything it takes to answer it here. */
function Card({ work, ask, project }: { work: Work; ask?: Ask; project?: string }) {
  return (
    <article className={styles.card} data-glide={`${work.root} ${work.id}`} data-lane="waiting" tabIndex={0} aria-label={work.title} onKeyDown={(event) => answerByKey(event, work, ask)}>
      <header><StatusDot status="waiting" /><b className="cut">{work.title}</b><small>{[project, ago(work.since)].filter(Boolean).join(' · ')}</small></header>
      {ask ? <AskText work={work} ask={ask} /> : <p>{t('ask.on_screen')}</p>}
      <footer>
        {ask && <AskAnswers work={work} ask={ask} small keys />}
        {(!ask || isDecision(ask)) && <span className="grow" />}
        <Button small kind="ghost" onClick={() => openWork(work)}>{t('work.open')}</Button>
      </footer>
    </article>
  )
}

function Lines({ name, work, project }: { name: WorkGroup; work: Work[]; project: (work: Work) => string | undefined }) {
  const symbols = usePrefs((prefs) => prefs.sidebar.status_symbols)
  if (work.length === 0) return null
  return (
    <section className={styles.group} data-lane={name}>
      <h2>{t(`work.${name}`)}</h2>
      {work.map((one) => {
        const who = speaker(one)
        return (
          <button type="button" key={`${one.root} ${one.id}`} data-glide={`${one.root} ${one.id}`} className={styles.line} onClick={() => openWork(who)}>
            <StatusDot status={who.status} symbols={symbols} label={t(`work.status.${who.status}`)} />
            <b className="cut">{one.title}{project(one) && <span>{project(one)}</span>}</b>
            <span className={styles.now}><AgentGlyph agent={who.agent} size={14} /><span className="cut">{saying(who)}</span></span>
            <small>{ago(who.since)}</small>
          </button>
        )
      })}
    </section>
  )
}
