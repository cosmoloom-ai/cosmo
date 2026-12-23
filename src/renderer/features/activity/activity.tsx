import { type ReactNode, useEffect, useMemo, useState } from 'react'
import type { ActivityQuery, ActivityShow, Deed, DeedKind } from '../../../shared/activity'
import { DEEDS } from '../../../shared/activity'
import { PageHead } from '../../app/page_head'
import { Icon, type IconName } from '../../kit/icon'
import { VirtualList } from '../../kit/list'
import { Select } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { Empty } from '../../kit/text'
import { dayTitle, timeOf } from '../../lib/days'
import { t } from '../../lib/i18n'
import { follow, live } from '../../lib/ipc'
import { openWork } from '../work/work'
import { useWorkspaces } from '../workspaces/workspaces'
import styles from './activity.module.css'

const ICONS: Record<DeedKind, IconName> = {
  started: 'play', message: 'message-square', received: 'message-square', replied: 'message-square', tool: 'square-terminal', edit: 'pencil', permission: 'hand', asked: 'circle-question-mark',
  reported: 'flag', error: 'circle-alert', done: 'circle-check', failed: 'circle-x', stopped: 'circle-stop'
}
const TONES: Partial<Record<DeedKind, 'ok' | 'err'>> = { reported: 'ok', done: 'ok', error: 'err', failed: 'err' }
const ALL = ''

/** The log, kept up to date while it is on screen; undefined until it is there. */
function useLog(root: string | null, show: ActivityShow): Deed[] | undefined {
  const [log, setLog] = useState<Deed[]>()
  useEffect(() => {
    const query: ActivityQuery = { root, show }
    return follow(live.activity.log, query, (update) => {
      if ('set' in update) setLog(update.set.head)
      else if ('patch' in update) setLog((before = []) => [...update.patch.head, ...before.slice(before.length - update.patch.keep)])
    })
  }, [root, show])
  return log
}

type Row = { day: string; ts: number } | { deed: Deed; again: boolean; sameTime: boolean }

/** The days with what happened on each, the newest first. `again`: the line above is of the same session; `sameTime`: of the same minute. */
function rowsOf(log: readonly Deed[]): Row[] {
  let [day, run, minute] = ['', '', 0]
  return log.flatMap((deed): Row[] => {
    const date = new Date(deed.ts).toDateString()
    const isNewDay = date !== day
    const again = !isNewDay && run === `${deed.root} ${deed.run}`
    const sameTime = !isNewDay && minute === Math.floor(deed.ts / 60_000)
    day = date
    minute = Math.floor(deed.ts / 60_000)
    run = `${deed.root} ${deed.run}`
    return [...(isNewDay ? [{ day: date, ts: deed.ts }] : []), { deed, again, sameTime }]
  })
}

/** What the agents did, by day, across every open workspace, and the way back to each session. */
export default function Activity({ head }: { head: ReactNode }) {
  const [workspace, setWorkspace] = useState(ALL)
  const [show, setShow] = useState<ActivityShow>('all')
  const open = useWorkspaces()?.open ?? []
  // One that was closed meanwhile has no log any more.
  const root = open.some((one) => one.root === workspace) ? workspace : null
  const log = useLog(root, show)
  const rows = useMemo(() => rowsOf(log ?? []), [log])
  return (
    <>
      <PageHead controls={<>
        {open.length > 1 && <Select bare name={t('activity.where')} value={root ?? ALL} onChange={setWorkspace} options={[{ value: ALL, label: t('automations.all_workspaces') }, ...open.map(({ root: value, name }) => ({ value, label: name }))]} />}
        {(rows.length > 0 || show !== 'all') && <Select bare name={t('activity.show')} value={show} onChange={setShow} options={(Object.keys(DEEDS) as ActivityShow[]).map((value) => ({ value, label: t(`activity.show_${value}`) }))} />}
      </>}>{head}</PageHead>
      {log && (rows.length
        ? <VirtualList items={rows} keyOf={(row) => ('day' in row ? row.day : `${row.deed.root} ${row.deed.run} ${row.deed.seq}`)} rowHeight={(row) => ('day' in row ? 48 : 36)} role="group" className={styles.log} label={t('hub.activity')}>
            {(row) => ('day' in row ? <h2 className={styles.day}>{dayTitle(row.ts)}</h2> : <Line {...row} project={root === null && open.length > 1 ? open.find((one) => one.root === row.deed.root)?.name : undefined} />)}
          </VirtualList>
        : <div className={styles.empty}><Empty icon="activity" title={t(show === 'all' ? 'activity.empty' : 'activity.none_of_these')} hint={show === 'all' ? t('activity.empty_hint') : undefined} /></div>)}
    </>
  )
}

function Line({ deed, again, sameTime, project }: { deed: Deed; again: boolean; sameTime: boolean; project?: string }) {
  const { root, run, title, agent, kind, ts } = deed
  return (
    <button type="button" className={styles.line} data-again={again || undefined} onClick={() => openWork({ root, id: run })}>
      <time data-same={sameTime || undefined}>{timeOf(ts)}</time>
      <Icon name={ICONS[kind]} size={14} color={TONES[kind] === 'err' ? 'var(--err)' : TONES[kind] === 'ok' ? 'var(--done)' : undefined} />
      <span className={styles.what}><span className="cut">{said(deed)}</span></span>
      <span className={styles.who}><AgentGlyph agent={agent} size={14} /><span className="cut">{title}{project && ` · ${project}`}</span></span>
    </button>
  )
}

/** A line in words. What somebody wrote stands for itself. */
function said({ kind, text, from, state, count }: Deed): string {
  if (kind === 'tool' && count > 1) return `${t('activity.tools', { n: count })} · ${text}`
  if (kind === 'received') return `${from ?? ''}: ${text}`
  if (kind === 'message') return `${t('activity.you')}: ${text}`
  if (kind === 'replied') return text
  const answered = state === null ? null : state === 'pending' || state === 'allowing' || state === 'denying' ? 'activity.pending' : `activity.state_${state}`
  return [t(`activity.${kind}`), text, answered && t(answered)].filter(Boolean).join(' · ')
}
