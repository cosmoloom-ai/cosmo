import { useMemo, useState } from 'react'
import type { IssueRow, IssueSource, PlannedTask } from '../../../shared/launch'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuTitle } from '../../kit/menu'
import { Busy } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { type LaunchSource as Source, openOverlay } from '../../lib/nav'
import styles from './launcher.module.css'

interface PlanProps {
  tasks: readonly PlannedTask[]
  onPick: (source: Source, task: PlannedTask) => void
}

/** A task of the plan as the brief. */
export const FromPlan = ({ tasks, onPick }: PlanProps) => (
  <Menu className={styles.sources} trigger={<button type="button" className={styles.option}><Icon name="list-checks" size={14} />{t('launch.from_plan')}</button>}>
    <Filtered label={t('launch.find_task')} rows={tasks} textOf={({ title, detail }) => `${title} ${detail}`}>
      {(found) => found.map((task) => <MenuItem key={task.id} icon="circle-dashed" onClick={() => onPick({ kind: 'task', id: task.id, label: '', title: task.title, url: null, text: [task.title, task.detail].filter(Boolean).join('\n\n') }, task)}>{task.title}</MenuItem>)}
    </Filtered>
  </Menu>
)

/** An open issue or pull request as the brief: from GitHub or where the repository is, and from connected trackers. */
export function FromIssue({ root, onPick }: { root: string; onPick: (source: Source) => void }) {
  const [reading, setReading] = useState(false)
  const pick = async ({ cwd }: IssueSource, { kind, id, label }: IssueRow): Promise<void> => {
    setReading(true)
    const brief = await attempt(() => api.forge.brief({ root, cwd, id }, kind))
    setReading(false)
    // Only the pull requests of the project's own repository have a worktree of the project.
    if (brief) onPick({ kind, id, label, ...brief, ...(kind === 'pull' && cwd === root && { place: { kind: 'pull', number: Number(label.slice(1)) } }) })
  }
  return (
    <Menu className={styles.sources} trigger={<button type="button" className={styles.option} disabled={reading}><Icon name="circle-dot" size={14} />{t(reading ? 'launch.reading' : 'launch.from_issue')}</button>}>
      <Issues root={root} onPick={(from, row) => void pick(from, row)} />
    </Menu>
  )
}

function Issues({ root, onPick }: { root: string; onPick: (from: IssueSource, row: IssueRow) => void }) {
  const sources = useLive(live.launch.issues, root)
  const rows = useMemo(() => (sources ?? []).flatMap((from) => (from.rows ?? []).map((row) => ({ from, row }))), [sources])
  if (!sources) return <p className={styles.said}><Busy>{t('launch.looking')}</Busy></p>
  return (
    <Filtered label={t('launch.find_issue')} rows={rows} textOf={({ row }) => `${row.label} ${row.title}`}>
      {(found) => sources.map((source) => <OneSource key={source.id} source={source} rows={found.filter(({ from }) => from.id === source.id).map(({ row }) => row)} onPick={(row) => onPick(source, row)} />)}
    </Filtered>
  )
}

function OneSource({ source: { name, rows: all, error, signIn }, rows, onPick }: { source: IssueSource; rows: IssueRow[]; onPick: (row: IssueRow) => void }) {
  return (
    <>
      <MenuTitle>{name}</MenuTitle>
      {signIn !== null ? <MenuItem icon="log-in" onClick={() => openOverlay('settings', { section: 'integrations' })}>{t('int.sign_in_to', { service: signIn })}…</MenuItem> : error ? <p className={styles.said} role="alert">{error}</p> : all === null ? <p className={styles.said}><Busy>{t('launch.looking')}</Busy></p> : all.length === 0 && <p className={styles.said}>{t('launch.no_open_issues')}</p>}
      {rows.map((row) => <MenuItem key={`${row.kind} ${row.id}`} icon={row.kind === 'pull' ? 'git-pull-request' : 'circle-dot'} trail={row.label} onClick={() => onPick(row)}>{row.title}</MenuItem>)}
    </>
  )
}

const FILTER_FROM = 8
/** Rows drawn at most: past these one types. */
const SHOWN = 100

function Filtered<T>({ label, rows, textOf, children }: { label: string; rows: readonly T[]; textOf: (row: T) => string; children: (found: T[]) => React.ReactNode }) {
  const [query, setQuery] = useState('')
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const found = rows.filter((row) => words.every((word) => textOf(row).toLocaleLowerCase().includes(word))).slice(0, SHOWN)
  return (
    <>
      {rows.length > FILTER_FROM && <Field bare icon="search" className={styles.search} aria-label={label} placeholder={label} value={query} onChange={setQuery} />}
      {children(found)}
      {found.length === 0 && words.length > 0 && <p className={styles.said}>{t('launch.no_match')}</p>}
    </>
  )
}
