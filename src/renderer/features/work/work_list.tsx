import { type KeyboardEvent, memo, type MouseEvent, useState } from 'react'
import { flat, WORK_GROUPS, type Work, type WorkGroup } from '../../../shared/work'
import { IconButton } from '../../kit/button'
import { useGlide } from '../../kit/glide'
import { Menu, useContextMenu } from '../../kit/menu'
import { AgentGlyph, StatusDot } from '../../kit/status'
import { useCommand } from '../../lib/commands'
import { ago, t, useLocale } from '../../lib/i18n'
import { usePage } from '../../lib/nav'
import { usePrefs } from '../../lib/prefs'
import { useWorkspaces } from '../workspaces/workspaces'
import { answerByKey, AskButtons } from './asks'
import { inGroup, isDecision, openNext, openWork, saying, speaker, useMinutes, useWork } from './work'
import { MissionMenu } from '../missions/mission_menu'
import { useWorkQuestion, WorkMenu, type WorkQuestion } from './work_menu'
import styles from './work_list.module.css'

/** How many of the earlier ones show before the user asks for all. */
const EARLIER = 5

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
  const [menu, onContextMenu] = useContextMenu<Work>((target) => (target.mission ? <MissionMenu mission={{ ...target, ...target.mission }} open /> : <WorkMenu work={target} ask={ask} open />))
  const [all, setAll] = useState(false)
  const open = useWorkspaces()?.open ?? []
  useMinutes()
  const pinned = usePrefs((prefs) => prefs.sidebar.pinned_runs)
  const list = useGlide<HTMLElement>(String(all))
  const groups = grouped(work ?? [], pinned)
  const ordered = groups.flatMap(([, list]) => list)
  useCommand('agent.next', () => openNext(ordered, 1))
  useCommand('agent.previous', () => openNext(ordered, -1))
  useCommand('session.select', (n) => ordered[n as number] !== undefined && openWork(speaker(ordered[n as number]!)))
  if (!work) return null
  if (work.length === 0) return <div className={styles.none}><b>{t('work.none')}</b>{t('work.none_hint')}</div>

  const shown = page.place === 'task' ? page.run : page.place === 'mission' ? page.id : null
  const group = ([name, list]: [Group, Work[]]) => {
    if (list.length === 0) return null
    const rows = name === 'earlier' && !all ? list.slice(0, EARLIER) : list
    return (
      <section key={name} className={styles.group} aria-label={t(`work.${name}`)}>
        <h2 data-turn={name === 'turn' || undefined}>{t(`work.${name}`)}{name !== 'earlier' && <span>{list.length}</span>}</h2>
        {rows.map((one) => (
          <Row
            key={`${one.root} ${one.id}`} work={one} on={shown !== null && flat([one]).some(({ id }) => id === shown)} project={open.length > 1 ? open.find(({ root }) => root === one.root)?.name : undefined}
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

interface RowProps {
  work: Work
  on: boolean
  /** Its project's name, when several are open. */
  project?: string
  ask: (question: WorkQuestion) => void
  onContextMenu: (event: MouseEvent, work: Work) => void
}

const Row = memo(function Row({ work, on, project, ask, onContextMenu }: RowProps) {
  useLocale()
  const who = speaker(work)
  const symbols = usePrefs((prefs) => prefs.sidebar.status_symbols)
  const question = who.asks[0]
  const helpers = flat(work.helpers).length
  return (
    <div className={styles.row} data-glide={`${work.root} ${work.id}`} data-asks={(question && isDecision(question)) || undefined} data-on={on || undefined} data-status={who.status} onContextMenu={(event) => onContextMenu(event, work)}>
      <button type="button" className={styles.open} data-row aria-current={on ? 'page' : undefined} onClick={() => openWork(who)} onKeyDown={(event) => answerByKey(event, who, question, false)}>
        <StatusDot status={who.status} symbols={symbols} label={t(`work.status.${who.status}`)} />
        <span className={styles.text}>
          <span className={styles.title}><b className="cut" data-tip={work.title} data-tip-when="cut">{work.title}</b><small>{ago(who.since)}</small></span>
          <span className={styles.now}><AgentGlyph agent={who.agent} size={13} /><span className="cut">{project && `${project} · `}{who !== work && who.role && `${who.role}: `}{saying(who)}</span>{helpers > 0 && <span className={styles.helpers} data-tip={t('work.helpers', { n: helpers })}>+{helpers}</span>}</span>
        </span>
      </button>
      <span className={styles.actions}>
        {question && isDecision(question) && <AskButtons work={who} ask={question} />}
        <Menu align="end" trigger={<IconButton icon="ellipsis" size={22} tip={t('work.actions')} />}>{work.mission ? <MissionMenu mission={{ ...work, ...work.mission }} /> : <WorkMenu work={work} ask={ask} />}</Menu>
      </span>
    </div>
  )
})
