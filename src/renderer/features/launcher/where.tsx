import { useDeferredValue, useEffect, useState } from 'react'
import type { RefChoice } from '../../../core/worktree_create'
import type { LaunchFacts, LaunchPlace } from '../../../shared/launch'
import { Field } from '../../kit/field'
import { Icon, type IconName } from '../../kit/icon'
import { Menu, MenuItem, MenuTitle, useCloseMenu } from '../../kit/menu'
import { Cut } from '../../kit/text'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import styles from './launcher.module.css'

const ICONS: Record<LaunchPlace['kind'], IconName> = { new: 'git-branch', here: 'folder', tree: 'folder-git-2', pull: 'git-pull-request', machine: 'server' }
const lastPart = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

interface WhereProps {
  root: string
  facts: LaunchFacts | undefined
  value: LaunchPlace
  onChange: (place: LaunchPlace) => void
  /** Several agents work side by side: each needs a worktree of its own. */
  several: boolean
}

/** Where it runs: a worktree of its own from any branch, the project's folder, a worktree that is there, another computer. */
export function Where({ root, facts, value, onChange, several }: WhereProps) {
  const name = value.kind === 'new' ? t('task.new_worktree')
    : value.kind === 'here' ? t('launch.this_folder')
    : value.kind === 'tree' ? lastPart(value.path)
    : value.kind === 'pull' ? t('launch.pull_branch', { n: value.number })
    : (facts?.machines.find(({ id }) => id === value.id)?.name ?? '')
  // Without git and other computers there is nothing to choose.
  if (facts && !facts.git && facts.machines.length === 0) return <span className={styles.still}><Icon name="folder" size={14} />{t('launch.this_folder')}</span>
  return (
    <>
      <Menu side="top" trigger={<button type="button" className={styles.option} data-testid="launch-place" aria-label={t('launch.where', { place: name })}><Icon name={ICONS[value.kind]} size={14} /><Cut>{name}</Cut><Icon name="chevron-down" size={12} /></button>}>
        <Places root={root} facts={facts} value={value} onChange={onChange} several={several} />
      </Menu>
      {value.kind === 'new' && facts?.git && <StartsFrom root={root} branch={facts.branch} value={value.base} onChange={(base) => onChange({ kind: 'new', base })} />}
      {value.kind === 'machine' && <Field bare className={styles.folder} aria-label={t('launch.machine_folder', { machine: name })} placeholder={t('launch.machine_folder_hint')} value={value.folder} onChange={(folder) => onChange({ ...value, folder })} />}
    </>
  )
}

function Places({ root, facts, value, onChange, several }: WhereProps) {
  const trees = useLive(live.worktrees.list, facts?.git ? root : null)?.trees.filter(({ is_main, gone }) => !is_main && !gone)
  return (
    <>
      {facts?.git && <MenuItem icon="git-branch" checked={value.kind === 'new'} hint={t('launch.new_worktree_hint')} onClick={() => onChange({ kind: 'new', base: null })}>{t('task.new_worktree')}</MenuItem>}
      <MenuItem icon="folder" checked={value.kind === 'here'} disabled={several} hint={several ? t('launch.own_worktrees') : facts?.branch ? t('launch.this_folder_on', { branch: facts.branch }) : undefined} onClick={() => onChange({ kind: 'here' })}>{t('launch.this_folder')}</MenuItem>
      {!several && trees && trees.length > 0 && (
        <>
          <MenuTitle>{t('launch.worktrees')}</MenuTitle>
          {trees.map(({ path, name, branch }) => <MenuItem key={path} icon="folder-git-2" checked={value.kind === 'tree' && value.path === path} hint={branch && branch !== name ? branch : undefined} onClick={() => onChange({ kind: 'tree', path })}>{name}</MenuItem>)}
        </>
      )}
      {!several && facts && facts.machines.length > 0 && (
        <>
          <MenuTitle>{t('launch.machines')}</MenuTitle>
          {facts.machines.map(({ id, name }) => <MenuItem key={id} icon="server" checked={value.kind === 'machine' && value.id === id} onClick={() => onChange({ kind: 'machine', id, folder: localStorage.getItem(`folder on ${id}`) ?? '' })}>{name}</MenuItem>)}
        </>
      )}
    </>
  )
}

interface StartsProps {
  root: string
  /** The branch of the project's folder: where a worktree starts when nothing else is chosen. */
  branch: string | null
  value: string | null
  onChange: (base: string | null) => void
}

/** The branch or commit a new worktree starts from. */
export function StartsFrom({ side = 'top', ...starts }: StartsProps & { side?: 'top' | 'bottom' }) {
  const { branch, value } = starts
  const name = value ?? branch
  return (
    <Menu side={side} role="dialog" className={styles.starts} trigger={<button type="button" className={styles.option} data-testid="launch-base" aria-label={t('launch.from_which', { branch: name ?? t('wt.head') })}><Cut>{t('launch.from', { branch: name ?? t('wt.head') })}</Cut><Icon name="chevron-down" size={12} /></button>}>
      <Starts {...starts} />
    </Menu>
  )
}

function Starts({ root, branch, value, onChange }: StartsProps) {
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const [{ list: found, of }, setFound] = useState<{ list: RefChoice[]; of: string | null }>({ list: [], of: null })
  /** Enter was pressed before the answer to what is written came: its first is taken then, and nothing of the old list. */
  const [isWaiting, setIsWaiting] = useState(false)
  const close = useCloseMenu()
  const wanted = useDeferredValue(query.trim())
  useEffect(() => {
    let current = true
    void api.worktrees.starts(root, wanted).then((list) => {
      if (!current) return
      setFound({ list, of: wanted })
      setAt(0)
    }, () => {})
    return () => {
      current = false
    }
  }, [root, wanted])
  const take = (one: RefChoice | undefined): void => {
    if (!one) return
    onChange(one.name === branch ? null : one.name)
    close()
  }
  const isAnswered = of === query.trim()
  useEffect(() => {
    if (!isWaiting || !isAnswered) return
    setIsWaiting(false)
    take(found[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWaiting, isAnswered])
  return (
    <>
      <Field
        bare icon="search" className={styles.search} aria-label={t('launch.find_branch')} placeholder={t('wt.from_search')} value={query} onChange={(next) => { setQuery(next); setIsWaiting(false) }} onEnter={() => (isAnswered ? take(found[at]) : setIsWaiting(true))} aria-controls="starts" aria-activedescendant={found[at] && `start-${at}`}
        onKeyDown={(event) => {
          const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
          if (!by || found.length === 0) return
          event.preventDefault()
          setAt((at + by + found.length) % found.length)
        }}
      />
      <div id="starts" role="listbox" aria-label={t('launch.find_branch')} className={styles.startList}>
        {found.map((one, i) => (
          <button key={`${one.kind} ${one.name}`} id={`start-${i}`} type="button" role="option" tabIndex={-1} aria-selected={i === at} ref={i === at ? (row) => void row?.scrollIntoView({ block: 'nearest' }) : undefined} onClick={() => take(one)} onPointerMove={() => setAt(i)}>
            <Icon name={one.kind === 'commit' ? 'git-commit-horizontal' : 'git-branch'} size={14} /><Cut>{one.name}</Cut><small className="cut">{one.detail}</small>{one.name === (value ?? branch) && <Icon name="check" size={13} />}
          </button>
        ))}
        {found.length === 0 && wanted && <p>{t('launch.no_branch')}</p>}
      </div>
    </>
  )
}
