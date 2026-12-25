import { type KeyboardEvent, memo, type MouseEvent, type ReactNode, useState } from 'react'
import { flat, WORK_GROUPS, type Work, type WorkGroup } from '../../../shared/work'
import { IconButton } from '../../kit/button'
import { useGlide } from '../../kit/glide'
import { Icon } from '../../kit/icon'
import { Menu, useContextMenu } from '../../kit/menu'
import { AgentGlyph, StatusDot } from '../../kit/status'
import { agentName } from '../../lib/agent_names'
import { useCommand } from '../../lib/commands'
import { ago, t, useLocale } from '../../lib/i18n'
import { usePage } from '../../lib/nav'
import { usePrefs } from '../../lib/prefs'
import { useWorkspaces } from '../workspaces/workspaces'
import { answerByKey, AskButtons } from './asks'
import { setKept } from './pin_item'
import { inGroup, isDecision, openNext, openWork, saying, useMinutes, useWork } from './work'
import { useWorkQuestion, WorkMenu, type WorkQuestion } from './work_menu'
import styles from './work_list.module.css'

/** How many of the earlier ones show before the user asks for all. */
const EARLIER = 5
/** And of those that work for one task. */
const HELPERS = 5

type Group = WorkGroup | 'pinned'

/** Who waits for the user, then what the user pinned (in that order, whatever it does), then the others by what they need. */
function grouped(work: readonly Work[], pinned: readonly string[]): [name: Group, list: Work[]][] {
  const isPinned = ({ id, group }: Work): boolean => group !== 'turn' && pinned.includes(id)
  const rest = work.filter((one) => !isPinned(one))
  const [turn, ...others] = WORK_GROUPS.map((name): [Group, Work[]] => [name, inGroup(rest, name)])
  return [turn!, ['pinned', work.filter(isPinned).sort((a, b) => pinned.indexOf(a.id) - pinned.indexOf(b.id))], ...others]
}

/** The sidebar's list: the sessions of all open projects by what they need. */
export function WorkList() {
  const work = useWork()
  const page = usePage()
  const { question, ask } = useWorkQuestion()
  const [menu, onContextMenu] = useContextMenu<Work>((target) => <WorkMenu work={target} ask={ask} open />)
  const [all, setAll] = useState(false)
  const open = useWorkspaces()?.open ?? []
  useMinutes()
  const pinned = usePrefs((prefs) => prefs.sidebar.pinned_runs)
  const list = useGlide<HTMLElement>(String(all))
  const groups = grouped(work ?? [], pinned)
  const ordered = groups.flatMap(([, list]) => list)
  useCommand('agent.next', () => openNext(ordered, 1))
  useCommand('agent.previous', () => openNext(ordered, -1))
  useCommand('session.select', (n) => ordered[n as number] !== undefined && openWork(ordered[n as number]!))
  if (!work) return null
  if (work.length === 0) return <div className={styles.none}><b>{t('work.none')}</b>{t('work.none_hint')}</div>

  const shown = page.place === 'task' ? page.run : null
  const group = ([name, list]: [Group, Work[]]) => {
    if (list.length === 0) return null
    const rows = name === 'earlier' && !all ? list.slice(0, EARLIER) : list
    return (
      <section key={name} className={styles.group} aria-label={t(`work.${name}`)}>
        <h2 data-turn={name === 'turn' || undefined}>{t(`work.${name}`)}{name !== 'earlier' && <span>{list.length}</span>}</h2>
        {rows.map((one) => (
          <Task
            key={`${one.root} ${one.id}`} work={one} shown={flat([one]).some(({ id }) => id === shown) ? shown : null} project={open.length > 1 ? open.find(({ root }) => root === one.root)?.name : undefined}
            ask={ask} onContextMenu={onContextMenu}
          />
        ))}
        {rows.length < list.length && <button type="button" className={styles.more} onClick={() => setAll(true)}>{t('work.more', { n: list.length })}</button>}
        {name === 'earlier' && all && list.length > EARLIER && <button type="button" className={styles.more} onClick={() => setAll(false)}>{t('work.less')}</button>}
      </section>
    )
  }
  return <nav ref={list} className={styles.list} aria-label={t('work.tasks')} onKeyDown={moveBetweenRows}>{groups.map(group)}{menu}{question}</nav>
}

/** Up and down go from task to task. */
function moveBetweenRows(event: KeyboardEvent<HTMLElement>): void {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (!step) return
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-row]')]
  const next = rows[rows.indexOf((event.target as Element).closest('[data-row]') as HTMLElement) + step]
  if (!next) return
  event.preventDefault()
  next.focus()
}

interface TaskProps {
  work: Work
  /** The session on screen, when it is one of these. */
  shown: string | null
  /** Its project's name, when several are open. */
  project?: string
  ask: (question: WorkQuestion) => void
  onContextMenu: (event: MouseEvent, work: Work) => void
}

/** A task, and under it the sessions its agent handed work to. */
const Task = memo(function Task({ work, shown, project, ask, onContextMenu }: TaskProps) {
  useLocale()
  const isFolded = usePrefs((prefs) => prefs.sidebar.folded.includes(work.id))
  const [all, setAll] = useState(false)
  const helpers = flat(work.helpers)
  // Folded or not: who waits for the user and what is on screen can be seen.
  const seen = helpers.filter(({ id, status }, i) => id === shown || status === 'waiting' || (!isFolded && (all || i < HELPERS || status === 'working')))
  const acts = { ask, onContextMenu }
  const fold = helpers.length > 0 && (
    <button
      type="button" className={styles.fold} aria-expanded={!isFolded} aria-label={t('work.helpers', { n: helpers.length })} data-tip={t(isFolded ? 'work.show_helpers' : 'work.hide_helpers')}
      onClick={() => setKept('folded', work.id, !isFolded)}
    >
      <Icon name={isFolded ? 'chevron-right' : 'chevron-down'} size={12} />{helpers.length}
    </button>
  )
  return (
    <>
      <Row {...acts} work={work} on={shown === work.id} beside={fold}>
        <span className={styles.text}>
          <span className={styles.title}><b className="cut" data-tip={work.title} data-tip-when="cut">{work.title}</b><small>{ago(work.since)}</small></span>
          <span className={styles.now}><AgentGlyph agent={work.agent} size={13} /><span className="cut">{project && `${project} · `}{saying(work)}</span></span>
        </span>
      </Row>
      {seen.length > 0 && (
        <div role="group" className={styles.helpers} aria-label={t('work.helpers_of', { name: work.title })}>
          {seen.map((one) => (
            <Row key={one.id} {...acts} work={one} on={shown === one.id} isHelper>
              <AgentGlyph agent={one.agent} size={13} />
              <span className={styles.title} data-tip={`${one.title}\n${agentName(one.agent)} · ${saying(one)}`}><b className="cut">{one.title}</b><small>{ago(one.since)}</small></span>
            </Row>
          ))}
          {!isFolded && (all || seen.length < helpers.length) && (
            <button type="button" className={styles.more} onClick={() => setAll(!all)}>{all ? t('work.less') : t('work.more', { n: helpers.length })}</button>
          )}
        </div>
      )}
    </>
  )
})

interface RowProps extends Pick<TaskProps, 'work' | 'ask' | 'onContextMenu'> {
  on: boolean
  isHelper?: boolean
  /** What it says of the session. */
  children: ReactNode
  /** A button that does something else than open it. */
  beside?: ReactNode
}

function Row({ work, on, isHelper, children, beside, ask, onContextMenu }: RowProps) {
  const symbols = usePrefs((prefs) => prefs.sidebar.status_symbols)
  const question = work.asks[0]
  return (
    <div
      className={styles.row} data-helper={isHelper} data-glide={`${work.root} ${work.id}`} data-asks={(question && isDecision(question)) || undefined} data-on={on || undefined} data-status={work.status}
      onContextMenu={(event) => onContextMenu(event, work)}
    >
      <button type="button" className={styles.open} data-row aria-current={on ? 'page' : undefined} onClick={() => openWork(work)} onKeyDown={(event) => answerByKey(event, work, question, false)}>
        <StatusDot status={work.status} symbols={symbols} label={t(`work.status.${work.status}`)} />
        {children}
      </button>
      {beside}
      <span className={styles.actions}>
        {question && isDecision(question) && <AskButtons work={work} ask={question} />}
        <Menu align="end" trigger={<IconButton icon="ellipsis" size={22} tip={t('work.actions')} />}><WorkMenu work={work} ask={ask} /></Menu>
      </span>
    </div>
  )
}
