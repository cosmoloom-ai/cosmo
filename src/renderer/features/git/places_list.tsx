import { type ReactNode, useMemo, useState } from 'react'
import type { BranchRow, Places } from '../../../shared/git'
import type { Checkout } from '../../../shared/review'
import type { Work } from '../../../shared/work'
import { IconButton } from '../../kit/button'
import { Confirm } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine, useContextMenu } from '../../kit/menu'
import { StatusDot } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, type RemoteError } from '../../lib/ipc'
import { goTo, openOverlay } from '../../lib/nav'
import { usePrefs } from '../../lib/prefs'
import { tellDone } from '../review/steps'
import { openWork, saying, useWork } from '../work/work'
import { workIn } from '../worktrees/work_in'
import { NameDialog } from './dialogs'
import styles from './git.module.css'
import { Rows } from './panes'

type Line = { kind: 'title'; id: 'branches' | 'remotes' | 'tags'; n: number } | { kind: 'branch'; branch: BranchRow } | { kind: 'remote' | 'tag'; name: string }
type Asked = { kind: 'new'; from: string | null } | { kind: 'rename'; name: string } | { kind: 'force'; name: string; why: string }

const nameOf = (line: Line): string => (line.kind === 'title' ? line.id : line.kind === 'branch' ? line.branch.name : line.name)
const keyOf = (line: Line): string => `${line.kind} ${nameOf(line)}`

/** The sessions on each branch that is checked out somewhere, the one that needs the user most first. What ended in the project's own folder is over. */
function agentsOn(work: readonly Work[], { root, cwd }: Checkout, branches: readonly BranchRow[]): Map<string, Work[]> {
  const folders = branches.flatMap(({ worktree }) => worktree ?? [])
  const on = (folder: string): Work[] => workIn(work, root, folder, folders).filter(({ group }) => group !== 'earlier')
  return new Map(branches.flatMap(({ name, worktree, current }) => {
    const there = worktree !== null || current ? on(worktree ?? cwd) : []
    return there.length > 0 ? [[name, there]] : []
  }))
}

interface PlacesListProps {
  at: Checkout
  places: Places
  /** What the history is narrowed to. */
  shown: string | null
  show: (ref: string | null) => void
  compare: (from: string, to: string) => void
  /** Back to the commits, where it stands in their place. */
  onClose: () => void
}

/** The branches and tags beside the history: a click narrows it to one. */
export function PlacesList({ at, places, shown, show, compare, onClose }: PlacesListProps) {
  const [query, setQuery] = useState('')
  const [asked, setAsked] = useState<Asked | null>(null)
  const lines = useMemo(() => linesOf(places, query.trim().toLowerCase()), [places, query])
  const work = useWork()
  const agents = useMemo(() => agentsOn(work ?? [], at, places.branches), [work, at, places.branches])
  const agentsOf = (line: Line): readonly Work[] => (line.kind === 'branch' ? agents.get(line.branch.name) : undefined) ?? []
  const close = (): void => setAsked(null)

  const remove = async (name: string, force: boolean): Promise<void> => {
    try {
      tellDone(t('forge.branch_deleted', { name }), await api.git.deleteBranch(at, name, force))
    } catch (error) {
      if (force) throw error
      setAsked({ kind: 'force', name, why: (error as RemoteError).message })
    }
  }
  const switchTo = (name: string): Promise<unknown> => attempt(() => api.git.switchTo(at, name), t('forge.not_switched'))
  const actions = (line: Line): ReactNode => {
    if (line.kind === 'title') return null
    const name = nameOf(line)
    const branch = line.kind === 'branch' ? line.branch : null
    return (
      <>
        {canSwitch(line) && <MenuItem icon="arrow-right" onClick={() => void switchTo(name)}>{t('forge.switch_to')}</MenuItem>}
        {branch?.worktree && <MenuItem icon="folder-git-2" onClick={() => goTo({ place: 'git', view: 'changes', item: branch.worktree! }, at.root)}>{t('forge.show_worktree')}</MenuItem>}
        <MenuItem icon="folder-git-2" onClick={() => openOverlay('worktree', { create: { from: name } })}>{t('forge.new_worktree')}</MenuItem>
        <MenuItem icon="git-branch" onClick={() => setAsked({ kind: 'new', from: name })}>{t('forge.new_branch_here')}</MenuItem>
        {places.current !== null && places.current !== name && <MenuItem icon="git-compare" onClick={() => compare(places.current!, name)}>{t('forge.compare_to', { name: places.current })}</MenuItem>}
        <MenuItem icon="clipboard-copy" onClick={() => void navigator.clipboard.writeText(name)}>{t('forge.copy_name')}</MenuItem>
        {branch && <><MenuLine /><MenuItem icon="pencil" onClick={() => setAsked({ kind: 'rename', name })}>{t('forge.rename')}</MenuItem></>}
        {branch && !branch.current && !branch.worktree && <MenuItem icon="trash" danger onClick={() => void attempt(() => remove(name, false))}>{t('common.delete')}</MenuItem>}
        {line.kind === 'tag' && <><MenuLine /><MenuItem icon="trash" danger onClick={() => void attempt(async () => tellDone(t('forge.tag_deleted', { name }), await api.git.deleteTag(at, name)))}>{t('common.delete')}</MenuItem></>}
      </>
    )
  }
  const [menu, openMenu] = useContextMenu<Line>(actions)
  return (
    <div className={`${styles.side} ${styles.places}`}>
      <div className={styles.tools}>
        <span className={styles.narrow}><IconButton icon="arrow-left" tip={t('forge.back')} onClick={onClose} /></span>
        <Field small icon="search" value={query} onChange={setQuery} placeholder={t('forge.find_branch')} aria-label={t('forge.find_branch')} onEscape={query ? () => setQuery('') : undefined} />
      </div>
      <Rows
        label={t('git.branches')} items={lines} keyOf={keyOf} picked={lines.map(keyOf).find((key) => shown !== null && key.endsWith(` ${shown}`)) ?? null} height={(line) => (line.kind === 'title' ? 30 : agentsOf(line).length > 0 ? 48 : 32)}
        pick={(line) => show(nameOf(line))} enter={(line) => { if (canSwitch(line)) void switchTo(nameOf(line)) }} menu={openMenu} isHead={(line) => line.kind === 'title'}
      >
        {(line) => line.kind === 'title' ? (
          <div className={styles.title}>{t(TITLES[line.id])}{line.id === 'branches' && <IconButton icon="plus" size={20} iconSize={12} tip={t('forge.new_branch')} onClick={() => setAsked({ kind: 'new', from: null })} />}</div>
        ) : <PlaceRow line={line} base={places.base} agents={agentsOf(line)} actions={<Menu align="end" trigger={<IconButton icon="ellipsis" size={24} iconSize={13} tip={t('common.more')} />}>{actions(line)}</Menu>} />}
      </Rows>
      {menu}
      {asked?.kind === 'new' && <NameDialog title={t('forge.new_branch')} label={t('forge.branch_name')} action={t('forge.make_branch')} onClose={close} run={(name) => api.git.newBranch(at, name, asked.from, true)} />}
      {asked?.kind === 'rename' && <NameDialog title={t('forge.rename_title', { name: asked.name })} label={t('forge.branch_name')} value={asked.name} action={t('forge.rename')} onClose={close} run={(name) => api.git.renameBranch(at, asked.name, name)} />}
      {asked?.kind === 'force' && <Confirm danger title={t('forge.force_delete', { name: asked.name })} text={asked.why} action={t('forge.delete_anyway')} onClose={close} onConfirm={() => remove(asked.name, true)} />}
    </div>
  )
}
const canSwitch = (line: Line): boolean => line.kind === 'remote' || (line.kind === 'branch' && !line.branch.current && !line.branch.worktree)

function PlaceRow({ line, base, agents, actions }: { line: Exclude<Line, { kind: 'title' }>; base: string | null; agents: readonly Work[]; actions: ReactNode }) {
  const branch = line.kind === 'branch' ? line.branch : null
  const name = nameOf(line)
  return (
    <>
      <Icon name={branch ? (branch.current ? 'check' : branch.worktree ? 'folder-git-2' : 'git-branch') : line.kind === 'tag' ? 'flag' : 'cloud'} size={13} />
      <span className={styles.branch}>
        <span className="cut" data-tip={name} data-tip-when="cut" data-current={branch?.current || undefined}>{name}</span>
        {agents[0] && <Agent work={agents[0]} more={agents.length - 1} />}
      </span>
      {branch && name !== base && (branch.ahead > 0 || branch.behind > 0) && (
        <span className={styles.end} data-tip={t('forge.against', { base: base ?? '' })}>{[branch.ahead > 0 && `↑${branch.ahead}`, branch.behind > 0 && `↓${branch.behind}`].filter(Boolean).join(' ')}</span>
      )}
      <span className={styles.does} onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>{actions}</span>
    </>
  )
}

/** What the agent on a branch does, as in the sidebar; a click goes to its task. */
function Agent({ work, more }: { work: Work; more: number }) {
  const symbols = usePrefs((prefs) => prefs.sidebar.status_symbols)
  return (
    <button type="button" className={styles.agent} data-tip={work.title} data-testid="branch-agent" onClick={(event) => { event.stopPropagation(); openWork(work) }} onDoubleClick={(event) => event.stopPropagation()}>
      <StatusDot status={work.status} symbols={symbols} label={t(`work.status.${work.status}`)} />
      <span className="cut">{saying(work)}</span>
      {more > 0 && <span className="fixed">+{more}</span>}
    </button>
  )
}
const TITLES = { branches: 'git.branches', remotes: 'forge.remotes', tags: 'git.tags' } as const

function linesOf({ branches, remotes, tags }: Places, query: string): Line[] {
  const has = (name: string): boolean => name.toLowerCase().includes(query)
  const group = (id: 'branches' | 'remotes' | 'tags', rows: Line[]): Line[] => (rows.length > 0 || (id === 'branches' && !query) ? [{ kind: 'title', id, n: rows.length }, ...rows] : [])
  return [
    ...group('branches', branches.filter(({ name }) => has(name)).map((branch) => ({ kind: 'branch', branch }))),
    ...group('remotes', remotes.filter(({ name }) => has(name)).map(({ name }) => ({ kind: 'remote', name }))),
    ...group('tags', tags.filter(({ name }) => has(name)).map(({ name }) => ({ kind: 'tag', name })))
  ]
}
