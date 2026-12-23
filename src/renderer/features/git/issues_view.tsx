import { useMemo, useState } from 'react'
import type { IssueList, IssuePlace, IssueQuery, IssueRow } from '../../../shared/forge'
import { Button, IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Select } from '../../kit/menu'
import { Empty } from '../../kit/text'
import { ago, t } from '../../lib/i18n'
import { api, live, useLiveState } from '../../lib/ipc'
import { BoardView } from './board_view'
import { ListFilter, NoRows, Waiting } from './forge_parts'
import { ForgeProblem } from './forge_problem'
import styles from './git.module.css'
import type { ViewProps } from './git_page'
import { IssueView, StateIcon } from './issue_view'
import { NewIssueDialog } from './new_issue'
import { Panes, Rows } from './panes'
import { itemOf, useIssuePlace } from './places'
import { useRead } from './use_read'

const LABELS = 3
const PAGE = 50

/** What the lists of a source are called. */
function filterName(service: IssuePlace['service'], filter: string): string {
  if (service === 'linear' || service === 'jira') return t(`int.${service}_${filter}`)
  return t(filter === 'closed' ? 'git.closed' : filter === 'assigned' ? 'int.assigned_to_me' : 'int.open_issues')
}

/** The issues of the source chosen for the project, and the picked one with what is said about it. */
export function IssuesView({ root, item, pick }: ViewProps) {
  const here = useIssuePlace(root, item)
  if (!here) return <Waiting />
  const { place, id, repository, path } = here
  const open = (next: string | null): void => pick(next === null ? null : itemOf(repository, next))
  const props = { root, place, item: id, pick: open }
  return place.kind === 'board' ? <BoardView key={place.id} {...props} path={path} repository={repository} /> : <Issues key={place.id} {...props} />
}

export interface PlaceProps extends ViewProps {
  place: IssuePlace
}

const groupKey = (root: string, source: string): string => `issues of ${root} ${source}`

function Issues({ root, place, item, pick }: PlaceProps) {
  const { cwd, source, service, name } = place
  const [filter, setFilter] = useState('')
  const [group, setGroup] = useState(() => localStorage.getItem(groupKey(root, source)))
  const [typed, setTyped] = useState('')
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const [adding, setAdding] = useState(false)
  const asked: Omit<IssueQuery, 'limit'> = { filter, group, search }
  const { value, error } = useLiveState(live.forge.issues, { root, cwd, source, ...asked, limit })
  // While more of the same is on its way, what is there stays.
  const [kept, setKept] = useState<{ of: string; list: IssueList } | null>(null)
  const of = JSON.stringify(asked)
  if (value && kept?.list !== value) setKept({ of, list: value })
  const list = value ?? (kept?.of === of ? kept.list : undefined)
  /** What it offers is known from its first list on. */
  const { filters = [], can = [] } = kept?.list ?? {}
  const { value: groups } = useRead(can.includes('groups') ? `${cwd}\0${source}` : null, () => api.forge.groups({ root, cwd, source }))

  const words = typed.trim().toLowerCase()
  // What was asked of the service is not sifted again: it may be a key or a query.
  const shown = useMemo(() => list?.rows.filter((row) => !words || words === search.toLowerCase() || `${row.name} ${row.title} ${row.author} ${row.assignee} ${row.status} ${row.labels.join(' ')}`.toLowerCase().includes(words)) ?? [], [list, words, search])
  const type = (next: string): void => {
    setTyped(next)
    if (!next.trim()) setSearch('')
  }
  const choose = (next: string): void => {
    setFilter(next)
    setLimit(PAGE)
  }
  const narrow = (next: string): void => {
    setGroup(next || null)
    setLimit(PAGE)
    if (next) localStorage.setItem(groupKey(root, source), next)
    else localStorage.removeItem(groupKey(root, source))
  }
  if (error && !list && !search) return <ForgeProblem root={root} error={error} at={place} />
  if (!list && !item && !kept) return <Waiting />
  const isFirst = !filter || filter === filters[0]
  if (list?.rows.length === 0 && isFirst && !search && !group && !item) {
    return (
      <>
        <Empty icon="circle-dot" title={t('git.no_issues')} hint={t(service === 'github' || service === 'gitlab' ? 'forge.no_issues_hint' : 'forge.none_in_list', { list: filterName(service, filters[0]!) })}>
          {filters.includes('closed') ? <Button onClick={() => choose('closed')}>{t('forge.show_closed')}</Button> : filters.length > 1 && <Button onClick={() => choose(filters.find((one) => one === 'open' || one === 'all') ?? filters[1]!)}>{t('int.linear_open')}</Button>}
          {can.includes('create') && <Button kind="ghost" onClick={() => setAdding(true)}>{t('int.new_issue')}</Button>}
        </Empty>
        {adding && <NewIssueDialog {...{ root, cwd, source, name, group, pick }} onClose={() => setAdding(false)} />}
      </>
    )
  }
  return (
    <Panes picked={item !== null} onClose={() => pick(null)}>
      <div className={styles.side}>
        <ListFilter query={typed} onQuery={type} label={t(service === 'jira' ? 'int.search' : 'forge.find_issue')} onEnter={can.includes('search') ? () => setSearch(typed.trim()) : undefined}>
          {filters.length > 1 && <Select bare name={t('forge.which')} value={filter || filters[0]!} options={filters.map((one) => ({ value: one, label: filterName(service, one) }))} onChange={choose} />}
          {groups && groups.length > 1 && <Select bare name={t(service === 'linear' ? 'int.pick_team' : 'int.pick_project')} value={group ?? ''} options={[{ value: '', label: t(service === 'linear' ? 'int.all_teams' : 'forge.all_projects') }, ...groups.map(({ id, name: label, key }) => ({ value: id, label, hint: key !== label ? key : undefined }))]} onChange={narrow} />}
          {can.includes('create') && <IconButton icon="plus" size={26} tip={t('int.new_issue')} onClick={() => setAdding(true)} />}
        </ListFilter>
        {list?.note && <p className={styles.hinted} role="status">{t('int.jql_rejected', { reason: list.note })}</p>}
        {can.includes('search') && words && words !== search.toLowerCase() && <button type="button" className={styles.ask} onClick={() => setSearch(typed.trim())}><Icon name="search" size={12} /><span className="cut">{t('forge.ask_service', { service: name, words: typed.trim() })}</span><kbd>↵</kbd></button>}
        {error && !list ? <NoRows>{error.message}</NoRows> : !list ? <Waiting /> : shown.length === 0 ? <NoRows>{t(words ? 'forge.nothing_fits' : filter === 'closed' ? 'forge.no_closed' : 'int.no_issues')}</NoRows> : (
          <Rows label={t('git.issues')} items={shown} keyOf={({ id }) => id} picked={item} height={50} pick={({ id }) => pick(id)}>{(issue) => <Issue issue={issue} narrow={item !== null} />}</Rows>
        )}
        {list?.more && <Button small kind="ghost" className="fixed" disabled={!value} onClick={() => setLimit(limit + PAGE)}>{t('int.load_more')}</Button>}
      </div>
      {item && <div className={styles.detail}><IssueView key={item} of={{ root, cwd, id: item }} at={place} onClose={() => pick(null)} /></div>}
      {adding && <NewIssueDialog {...{ root, cwd, source, name, group, pick }} onClose={() => setAdding(false)} />}
    </Panes>
  )
}

function Issue({ issue: { name, title, open, status, priority, assignee, labels, author, updated }, narrow }: { issue: IssueRow; narrow: boolean }) {
  return (
    <>
      <StateIcon open={open} says={status} />
      <span className={styles.two}>
        <span className="cut" data-tip={title} data-tip-when="cut">{title}</span>
        <span className={styles.under}><span className="fixed">{name}</span><span className="cut">{[status, status ? assignee : author, narrow && labels.join(', ')].filter(Boolean).join(' · ')}</span></span>
      </span>
      {!narrow && priority && <span className={styles.end}>{priority}</span>}
      {!narrow && labels.slice(0, LABELS).map((label) => <span key={label} className={styles.label}>{label}</span>)}
      {!narrow && labels.length > LABELS && <span className={styles.label} data-tip={labels.slice(LABELS).join('\n')}>+{labels.length - LABELS}</span>}
      {updated !== null && <span className={styles.end}>{ago(updated)}</span>}
    </>
  )
}
