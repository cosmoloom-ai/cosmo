import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { RefChoice } from '../../../core/worktree_create'
import type { QuickOpenList } from '../../../shared/files'
import type { JumpShell, JumpTree } from '../../../shared/palette'
import type { PluginOffers } from '../../../shared/plugins'
import type { OverlayProps } from '../../app/overlays'
import { Dialog } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { VirtualList } from '../../kit/list'
import { Cut, Kbd } from '../../kit/text'
import { MAC, useCommand } from '../../lib/commands'
import { t, useLocale } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { useRoot } from '../../lib/nav'
import { currentPrefs, usePrefs } from '../../lib/prefs'
import { useWork } from '../work/work'
import { useWorkspaces } from '../workspaces/workspaces'
import { branchItems, commandItems, fileItems, helpItems, type Item, type Mode, newTreeItems, offeredCommands, placeItems, pluginItems, PREFIXES, projectItems, readQuery, sessionItems, settingItems, shellItems, SUGGESTED, treeItems, viewItems } from './items'
import styles from './palette.module.css'
import { rank } from './rank'
import { recent, remember } from './recent'

const MOST = 200
/** Sessions that have a key while nothing is typed. */
const NUMBERED = 6
const RECENT = 5
/** Files among everything else; `/` lists all. */
const FILES = 8
const ROW = 36
const TITLE = 30
/** Rows in view at once. */
const VIEW = 11
/** What belongs to no project. */
const NO_PROJECT: ReadonlySet<Mode> = new Set(['commands', 'settings', 'help'])

/** Finds and runs everything: sessions, commands, files, places, projects, worktrees, settings. A sign in front looks for one kind only. */
export default function Palette({ query: first = '', onClose }: OverlayProps<'palette'>) {
  const [text, setText] = useState(first)
  const [picked, setPicked] = useState(0)
  const { mode, query } = readQuery(text)
  const projects = useWorkspaces()?.open ?? []
  const [chosen, setChosen] = useState<string | null>(null)
  const canNarrow = projects.length > 1 && !NO_PROJECT.has(mode)
  const only = (canNarrow && projects.find(({ root }) => root === chosen)) || null
  const onlyName = usePrefs((prefs) => (only ? prefs.sidebar.ws_names[only.root] : '')) || only?.name
  const { items, reading } = useFound(mode, query.trim(), only?.root ?? null)
  const rows = useMemo(() => withTitles(items), [items])
  const at = Math.min(picked, items.length - 1)
  const current = items[at]

  const run = (item: Item | undefined): void => {
    if (!item) return
    if (item.types !== undefined) return write(item.types)
    remember(item.id)
    // What it does belongs to the page or opens a window of its own: the palette is gone by then.
    flushSync(onClose)
    void item.run()
  }
  const write = (next: string): void => {
    setText(next)
    setPicked(0)
  }
  const narrow = (to: string | null): void => {
    setChosen(to)
    setPicked(0)
  }
  /** One project after another, then all of them again. */
  const next = (step: 1 | -1): void => {
    const roots = [null, ...projects.map(({ root }) => root)]
    narrow(roots.at((roots.indexOf(only?.root ?? null) + step) % roots.length)!)
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Tab' && canNarrow && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault()
      return next(event.shiftKey ? -1 : 1)
    }
    if (event.key === 'Backspace' && only && !text) return narrow(null)
    const by = { ArrowDown: 1, ArrowUp: -1, PageDown: VIEW - 1, PageUp: 1 - VIEW }[event.key]
    if (!by || items.length === 0) return
    event.preventDefault()
    setPicked(Math.abs(by) === 1 ? (at + by + items.length) % items.length : Math.max(0, Math.min(items.length - 1, at + by)))
  }
  const numbered = text === '' ? items.filter(({ group }) => group === 'sessions') : []
  const height = Math.min(rows.reduce((sum, row) => sum + (typeof row === 'string' ? TITLE : ROW), 0), VIEW * ROW)

  return (
    <Dialog name={t('palette.title')} width={640} top={96} onClose={onClose} className={styles.dialog}>
      <Numbers onPick={(n) => run(numbered[n])} />
      <Field
        bare autoFocus icon="search" className={styles.search} role="combobox" aria-expanded aria-controls="found" aria-activedescendant={current && `found-${at}`} aria-label={t('palette.placeholder')} data-testid="palette-search"
        placeholder={only ? t('palette.in_project', { name: onlyName! }) : t('palette.placeholder')} value={text} onChange={write} onKeyDown={onKeyDown} onEnter={() => run(current)}
        end={only && <button type="button" tabIndex={-1} className={styles.only} aria-label={t('palette.all_projects')} data-tip={t('palette.all_projects')} onMouseDown={(event) => event.preventDefault()} onClick={() => narrow(null)}><span className="cut">{onlyName}</span><Icon name="x" size={12} /></button>}
      />
      <div className={styles.list} style={{ height }}>
        <VirtualList items={rows} role="listbox" label={t('palette.title')} keyOf={(row) => (typeof row === 'string' ? `title ${row}` : `${row.item.group} ${row.item.id}`)} rowHeight={(row) => (typeof row === 'string' ? TITLE : ROW)} active={rows.findIndex((row) => typeof row !== 'string' && row.at === at)}>
          {(row) => typeof row === 'string' ? <h3 className={styles.title}>{t(`palette.group.${row}`)}</h3> : (
            <button type="button" id={`found-${row.at}`} role="option" tabIndex={-1} aria-selected={row.at === at} className={styles.row} onPointerMove={() => row.at !== at && setPicked(row.at)} onMouseDown={(event) => event.preventDefault()} onClick={() => run(row.item)}>
              <Look item={row.item} number={numbered.indexOf(row.item)} />
            </button>
          )}
        </VirtualList>
      </div>
      {items.length === 0 && <p className={styles.none}>{t(reading ? 'quick_open.reading' : 'palette.no_results')}</p>}
      <footer className={styles.foot}>
        {PREFIXES.map(({ sign, what }) => <button key={sign} type="button" tabIndex={-1} aria-pressed={mode === what} onMouseDown={(event) => event.preventDefault()} onClick={() => write(mode === what ? query : `${sign}${query}`)}><kbd>{sign}</kbd>{t(`palette.group.${what}`)}</button>)}
        {canNarrow && <button type="button" tabIndex={-1} className={styles.narrow} aria-pressed={only !== null} onMouseDown={(event) => event.preventDefault()} onClick={() => next(1)}><kbd>Tab</kbd>{t('palette.by_project')}</button>}
      </footer>
    </Dialog>
  )
}

const Look = ({ item: { icon, lead, name, detail, keys }, number }: { item: Item; number: number }) => (
  <>
    <span className={styles.lead}>{lead ?? (icon && <Icon name={icon} size={15} />)}</span>
    <Cut className={styles.name}>{name}</Cut>
    {detail && <Cut className={styles.detail}>{detail}</Cut>}
    {number >= 0 && number < NUMBERED ? <Kbd>{MAC ? `⌘ ${number + 1}` : `Ctrl ${number + 1}`}</Kbd> : keys && <Kbd>{keys}</Kbd>}
  </>
)

/** While nothing is typed the first sessions have a key each. */
function Numbers({ onPick }: { onPick: (n: number) => void }) {
  useCommand('workspace.select', (n) => onPick(n as number))
  return null
}

/** The rows, each group under its title. */
function withTitles(items: readonly Item[]): (string | { item: Item; at: number })[] {
  return items.flatMap((item, at) => [...(item.group !== items[at - 1]?.group ? [item.group] : []), { item, at }])
}

/** What fits, in one project or in `only` null all; `reading`: the names of the files are still being read. */
function useFound(mode: Mode, query: string, only: string | null): { items: Item[]; reading: boolean } {
  const shown = useRoot()
  /** The project whose files and branches are looked through. */
  const root = only ?? shown
  const locale = useLocale()
  const work = useWork()
  const workspaces = useWorkspaces()
  // Asked once, before the palette lies over the page that offers them.
  const [offered] = useState(offeredCommands)
  const [used] = useState(recent)
  const [trees, setTrees] = useState<JumpTree[]>([])
  const [shells, setShells] = useState<JumpShell[]>([])
  const [plugins, setPlugins] = useState<PluginOffers>({ actions: [], panes: [] })
  const [branches, setBranches] = useState<RefChoice[]>([])
  useEffect(() => {
    let current = true
    void api.palette.trees().then((list) => current && setTrees(list), () => {})
    void api.palette.shells().then((list) => current && setShells(list), () => {})
    void api.plugins.offers().then((offers) => current && setPlugins(offers), () => {})
    return () => {
      current = false
    }
  }, [])
  const wantsFiles = root !== null && (mode === 'files' || (mode === 'all' && query.length > 1))
  const files = useFiles(wantsFiles ? root : null, query)
  const project = workspaces?.open.find((one) => one.root === root)
  const wantsBranches = root !== null && Boolean(project?.git) && query !== '' && (mode === 'trees' || mode === 'all')
  useEffect(() => {
    if (!wantsBranches || !root) return setBranches([])
    let current = true
    void api.worktrees.starts(root, query).then((list) => current && setBranches(list), () => {})
    return () => {
      current = false
    }
  }, [wantsBranches, root, query])

  const items = useMemo(() => {
    const names = currentPrefs().sidebar.ws_names
    const nameOf = (of: string, name: string): string => names[of] || name
    const projectOf = (of: string): string => (workspaces && workspaces.open.length > 1 ? nameOf(of, workspaces.open.find((one) => one.root === of)?.name ?? '') : '')
    const usedAt = (id: string): number => {
      const at = used.indexOf(id)
      return at < 0 ? 0 : used.length - at
    }
    const isIn = (item: Item): boolean => only === null || item.root === only
    const commands = commandItems(offered)
    const sessions = sessionItems(work ?? [], projectOf)
    const terminals = shellItems(shells, projectOf)
    const all = treeItems(trees, work ?? [], root, (workspaces?.open.length ?? 0) > 1)
    // `#12` and 12 are the pull request when nothing else has that name.
    const pull = /^#?\d{1,7}$/.test(query) ? Number(query.replace('#', '')) : null
    const make = project?.git ? newTreeItems(project.root, query, trees.filter((tree) => only === null || tree.root === only), pull) : []
    if (mode === 'help') return helpItems()
    if (mode === 'commands') return rank(commands, query, usedAt, MOST)
    if (mode === 'sessions') return query ? rank([...sessions, ...terminals].filter(isIn), query, usedAt, MOST) : [...sessions, ...terminals].filter(isIn).slice(0, MOST)
    if (mode === 'files') return root && files ? fileItems(root, files.list, files.query, query, true).slice(0, MOST) : []
    if (mode === 'settings') return query ? rank(settingItems(query), query, usedAt, MOST) : settingItems('')
    const mine = root === null ? [] : branchItems(root, branches, trees.filter((tree) => tree.root === root), query)
    if (mode === 'trees') return query ? [...rank([...all.filter(isIn), ...mine.slice(0, 20)], query, usedAt, MOST), ...make] : all.filter(isIn)
    const found = root && files ? fileItems(root, files.list, files.query, query, false).slice(0, FILES) : []
    if (only !== null) {
      const there = [...sessions, ...terminals, ...all].filter(isIn)
      return query ? rank([...there, ...found, ...mine.slice(0, 5)], query, usedAt, MOST) : there
    }

    const rest = [...placeItems(), ...viewItems(), ...commands, ...pluginItems(plugins, root), ...terminals, ...(workspaces ? projectItems(workspaces, root, nameOf) : []), ...all]
    if (!query) {
      const known = new Map([...rest].map((item) => [item.id, item]))
      const last = used.flatMap((id) => known.get(id) ?? []).slice(0, RECENT)
      const suggested = SUGGESTED.flatMap((id) => (last.some((item) => item.id === id) ? [] : (known.get(id) ?? [])))
      return [...sessions.slice(0, NUMBERED), ...last.map((item): Item => ({ ...item, group: 'recent' })), ...suggested.map((item): Item => ({ ...item, group: 'suggested' }))]
    }
    return rank([...sessions, ...rest, ...settingItems(query), ...found, ...mine.slice(0, 5)], query, usedAt, MOST)
    // The names of the rows are in the language on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale, mode, query, work, workspaces, offered, used, trees, shells, plugins, branches, files, root, only, project])
  return { items, reading: wantsFiles && (files === null || files.list.reading) }
}

/** The files for what is typed; until they are there, the last ones with what those were found for. */
function useFiles(root: string | null, query: string): { list: QuickOpenList; query: string } | null {
  const found = useLive(live.fileSearch.names, root === null ? null : { root, query, recent: [] })
  const last = useRef<{ list: QuickOpenList; query: string } | null>(null)
  if (found && (last.current?.list !== found || last.current.query !== query)) last.current = { list: found, query }
  return root === null ? null : last.current
}
