import { useMemo, useState } from 'react'
import type { ListState, PullRow, RepositoryPlace } from '../../../shared/forge'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Select } from '../../kit/menu'
import { Empty } from '../../kit/text'
import { ago, t } from '../../lib/i18n'
import { live, useLiveState } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { ListFilter, NoRows, PULL_STATES, VERDICTS, Waiting } from './forge_parts'
import { ForgeProblem } from './forge_problem'
import styles from './git.module.css'
import type { ViewProps } from './git_page'
import { Panes, Rows } from './panes'
import { itemOf, useRepositoryPlace } from './places'
import { PullView } from './pull_view'

/** The pull requests of a repository of the project, and the picked one with what is said, changed and checked. */
export function PullsView({ root, item, pick }: ViewProps) {
  const here = useRepositoryPlace(root, 'pulls', item)
  if (!here) return <Waiting />
  const { place, id } = here
  return <Pulls key={place.cwd} root={root} place={place} item={id} pick={(next) => pick(next === null ? null : itemOf(place.repository, next))} />
}

function Pulls({ root, place, item, pick }: ViewProps & { place: RepositoryPlace }) {
  const { cwd, service, closed } = place
  const [state, setState] = useState<ListState>('open')
  const [query, setQuery] = useState('')
  const { value: rows, error } = useLiveState(live.forge.pulls, { root, cwd, source: service, state })
  const words = query.trim().toLowerCase()
  const shown = useMemo(() => rows?.filter(({ title, name, author, branch }) => `${name} ${title} ${author} ${branch}`.toLowerCase().includes(words)) ?? [], [rows, words])
  if (error && !rows) return <ForgeProblem root={root} error={error} at={place} />
  if (!rows && !item) return <Waiting />
  if (rows?.length === 0 && state === 'open' && !item) {
    return (
      <Empty icon="git-pull-request" title={t('git.no_prs')} hint={t('forge.no_prs_hint')}>
        <Button onClick={() => goTo({ place: 'git', view: 'changes' }, root)}>{t('forge.show_changes')}</Button>
        {closed && <Button kind="ghost" onClick={() => setState('closed')}>{t('forge.show_closed')}</Button>}
      </Empty>
    )
  }
  return (
    <Panes picked={item !== null} onClose={() => pick(null)}>
      <div className={styles.side}>
        <ListFilter query={query} onQuery={setQuery} label={t('forge.find_pull')}>
          {closed && <Select bare name={t('forge.which')} value={state} options={[{ value: 'open', label: t('forge.open') }, { value: 'closed', label: t('git.closed') }]} onChange={setState} />}
        </ListFilter>
        {!rows ? <Waiting /> : shown.length === 0 ? <NoRows>{t(words ? 'forge.nothing_fits' : 'forge.no_closed')}</NoRows> : (
          <Rows label={t('git.pulls')} items={shown} keyOf={({ id }) => id} picked={item} height={50} pick={({ id }) => pick(id)}>{(pull) => <Pull pull={pull} />}</Rows>
        )}
      </div>
      {item && <div className={styles.detail}><PullView key={item} of={{ root, cwd, id: item }} at={place} pulls={rows ?? NONE} pick={pick} onClose={() => pick(null)} /></div>}
    </Panes>
  )
}
const NONE: readonly PullRow[] = []

function Pull({ pull: { name, title, state, author, branch, verdict, updated } }: { pull: PullRow }) {
  const [icon, color, says] = PULL_STATES[state]
  const seen = verdict && state === 'open' ? VERDICTS[verdict] : null
  return (
    <>
      <span role="img" aria-label={t(says)} data-tip={t(says)} className="fixed row"><Icon name={icon} size={14} color={color} /></span>
      <span className={styles.two}>
        <span className="cut" data-tip={title} data-tip-when="cut">{title}</span>
        <span className={styles.under}><span className="fixed">{name}</span><span className="cut">{author} · {branch}</span></span>
      </span>
      {seen && <span role="img" aria-label={t(seen[2])} data-tip={t(seen[2])} className="fixed row"><Icon name={seen[0]} size={13} color={seen[1]} /></span>}
      {updated !== null && <span className={styles.end}>{ago(updated)}</span>}
    </>
  )
}
