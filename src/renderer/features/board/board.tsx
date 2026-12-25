import { type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode, useCallback, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { speaker } from '../../../shared/work'
import type { Tree } from '../../../shared/worktrees'
import { PageHead } from '../../app/page_head'
import { Button, IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { useContextMenu } from '../../kit/menu'
import { Empty } from '../../kit/text'
import { dragCards, neighbour } from '../../kit/drag_cards'
import { attempt } from '../../kit/toasts'
import { useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api, live, useLives } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import { usePrefs } from '../../lib/prefs'
import { answerByKey } from '../work/asks'
import { useWork } from '../work/work'
import { chooseFolder, useWorkspaces } from '../workspaces/workspaces'
import { DeleteTrees } from '../worktrees/delete_tree'
import { Links } from '../worktrees/links'
import { openTree } from '../worktrees/open_tree'
import { LaneSign, laneName, useLanes } from '../worktrees/status'
import { TreeItems } from '../worktrees/tree_items'
import styles from './board.module.css'
import { TreeCard } from './card'
import { type Card, cardsOf, matches, type Project } from './model'
import { NewButton } from './new_button'
import { RenameTree } from './rename_tree'
import { Statuses } from './statuses'

/** Cards of a lane that are drawn before the user asks for more. */
const SHOWN = 100
const NO_WORK: never[] = []

/** The worktrees of all open projects by their status: what is planned, what is under way, what is to be looked at, what is done. */
export default function Board({ head, root }: { head: ReactNode; root: string }) {
  const lanes = useLanes()
  const open = useWorkspaces()?.open ?? NO_WORK
  const names = usePrefs((prefs) => prefs.sidebar.ws_names)
  const states = useLives(live.worktrees.list, open.map((one) => one.root))
  const work = useWork() ?? NO_WORK
  const [query, setQuery] = useState('')
  const text = useDeferredValue(query)
  const [more, setMore] = useState<ReadonlySet<string>>(new Set())
  const [asking, setAsking] = useState<{ what: 'delete' | 'rename' | 'links'; id: string; more?: readonly Tree[] } | null>(null)
  const [editing, setEditing] = useState(false)
  /** Where cards were put, until their worktrees say so themselves. */
  const [moved, setMoved] = useState<{ to: Record<string, string>; over: typeof states }>({ to: {}, over: states })
  const to = moved.over === states ? moved.to : NOWHERE
  const search = useRef<HTMLInputElement>(null)
  const board = useRef<HTMLDivElement>(null)

  const projects = useMemo<Project[]>(() => open.map(({ root: at, name }, n) => ({ root: at, name: names[at] || name, trees: states[n]?.value?.trees ?? [] })).filter(({ trees }) => trees.length > 0), [open, states, names])
  const cards = useMemo(() => cardsOf(projects, work, lanes, to), [projects, work, lanes, to])
  const shown = useMemo(() => {
    const words = text.toLocaleLowerCase().split(/\s+/).filter(Boolean)
    return cards.filter((card) => matches(card, words))
  }, [cards, text])
  const columns = useMemo(() => lanes.map(({ id }) => shown.filter(({ lane }) => lane === id)), [lanes, shown])
  const byId = useMemo(() => new Map(cards.map((card) => [card.id, card])), [cards])
  const isRead = states.every(({ value, error }) => value ?? error)
  const roots = projects.length ? projects : NO_WORK

  useCommand('view.find', () => search.current?.focus())
  const focusCard = (id: string | null | undefined): void => {
    const card = id && board.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`)
    if (card) return card.focus()
    // It is further down its lane than what is drawn.
    const lane = lanes[columns.findIndex((list) => list.some((one) => one.id === id))]
    if (lane) setMore((before) => (before.has(lane.id) ? before : new Set([...before, lane.id])))
  }
  /** The card the keyboard is on: in another lane it is drawn anew, and gets the keyboard back. */
  const kept = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (kept.current && document.activeElement === document.body) focusCard(kept.current)
  }, [columns, more])
  const keep = ({ target }: FocusEvent<HTMLElement>): void => {
    kept.current = target.closest<HTMLElement>('[data-task]')?.dataset.task ?? null
  }

  const latest = useRef({ byId, work })
  latest.current = { byId, work }
  const show = useCallback((id: string): void => {
    const card = latest.current.byId.get(id)
    if (card) void openTree(card.root, id, latest.current.work)
  }, [])
  const put = (id: string, lane: string | undefined): void => {
    const card = byId.get(id)
    if (!card || !lane || card.lane === lane) return
    setMoved({ to: { ...to, [id]: lane }, over: states })
    void attempt(async () => {
      try {
        await api.worktrees.setStatus(card.root, [id], lane)
      } catch (reason) {
        setMoved({ to: {}, over: states })
        throw reason
      }
    })
  }
  const [menu, openMenu] = useContextMenu<string>((id) => {
    const card = byId.get(id)
    return card && (
      <TreeItems
        root={card.root} tree={card.tree} all={projects.find((one) => one.root === card.root)?.trees ?? NO_WORK} keys onOpen={() => show(id)} onRename={() => setAsking({ what: 'rename', id })} onLinks={() => setAsking({ what: 'links', id })}
        onSparse={() => openOverlay('worktree', { root: card.root, sparse: id })} onDelete={(trees) => setAsking({ what: 'delete', id, more: trees })}
      />
    )
  })

  const byKey = (event: KeyboardEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement
    if (/^(input|textarea)$/i.test(target.tagName) || target.closest('[popover], dialog') || event.metaKey || event.ctrlKey) return
    const card = byId.get(target.closest<HTMLElement>('[data-task]')?.dataset.task ?? '')
    if (event.repeat && !event.key.startsWith('Arrow')) return target.tagName === 'BUTTON' ? undefined : event.preventDefault()
    if (card?.work) answerByKey(event, speaker(card.work), speaker(card.work).asks[0], false)
    if (event.defaultPrevented) return
    const done = (run: () => void): void => {
      event.preventDefault()
      run()
    }
    const at = lanes.findIndex(({ id }) => id === card?.lane)
    if (event.altKey && card && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return done(() => put(card.id, lanes[at + (event.key === 'ArrowRight' ? 1 : -1)]?.id))
    if (event.altKey) return
    if (event.key.startsWith('Arrow')) return done(() => focusCard(neighbour(columns, card?.id ?? null, event.key)))
    if (event.key.toLowerCase() === 'n') return done(() => openOverlay('worktree', { root: card?.root ?? (projects.some((one) => one.root === root) ? root : projects[0]?.root), create: {} }))
    if (!card || target.tagName === 'BUTTON') return
    if (event.key === 'Enter') return done(() => show(card.id))
    if (/^[1-9]$/.test(event.key)) return done(() => put(card.id, lanes[Number(event.key) - 1]?.id))
    if ((event.key === 'Delete' || event.key === 'Backspace') && !card.tree.is_main) return done(() => setAsking({ what: 'delete', id: card.id }))
  }
  const grab = (event: PointerEvent<HTMLElement>): void => {
    if (!(event.target as HTMLElement).closest('[data-task]')) kept.current = null
    dragCards<string>(event, NONE, ([id], lane) => id && put(id, lane), true)
  }

  const failed = states.flatMap(({ error }, n) => (error && open[n] ? [`${open[n].name}: ${error.message}`] : []))
  const several = projects.length > 1
  const firstId = columns.find((list) => list.length)?.[0]?.id
  const parentOf = (card: Card): string | undefined => (card.tree.parent === null ? undefined : byId.get(card.tree.parent)?.tree.name)
  const on = asking ? byId.get(asking.id) : undefined
  const isEmpty = isRead && cards.length === 0
  return (
    <>
      <PageHead
        controls={
          <>
            {cards.length > 0 && <Button small kind="ghost" icon="square-kanban" onClick={() => setEditing(true)}>{t('board.statuses')}</Button>}
            {cards.length > 0 && <NewButton projects={roots} trigger={<Button small kind="primary" icon="plus">{t('worktrees.new')}</Button>} />}
          </>
        }
      >
        {head}
      </PageHead>
      {isEmpty ? (
        <div className={styles.empty}>
          {projects.length ? (
            <Empty icon="square-kanban" title={t('board.none')} hint={t('board.none_hint')}>
              <div className={styles.start}><NewButton projects={roots} trigger={<Button kind="primary" icon="plus">{t('worktrees.new')}</Button>} /><Button kind="ghost" onClick={() => openOverlay('launcher', { root: projects[0]!.root })}>{t('work.new')}</Button></div>
            </Empty>
          ) : <Empty icon="folder-git-2" title={t('board.no_projects')} hint={failed[0] ?? t('board.no_projects_hint')}><Button kind="primary" onClick={() => void chooseFolder()}>{t('ws.open_folder')}</Button></Empty>}
        </div>
      ) : (
        <div className={styles.main} onKeyDown={byKey}>
          {cards.length > 0 && (
            <div className={styles.filters}>
              <Field ref={search} small bare icon="search" value={query} onChange={setQuery} onEnter={() => focusCard(firstId)} onEscape={() => (query ? setQuery('') : focusCard(firstId))} placeholder={t('worktrees.find')} aria-label={t('worktrees.find')} />
              {shown.length < cards.length && <span>{t('board.matches', { n: shown.length, total: cards.length })}</span>}
              {failed.map((line) => <span key={line} role="alert" className={styles.failed}>{line}</span>)}
            </div>
          )}
          <div ref={board} className={styles.board} onFocus={keep} onPointerDown={grab}>
            {lanes.map((lane, n) => {
              const list = columns[n]!
              const drawn = more.has(lane.id) ? list : list.slice(0, SHOWN)
              return (
                <section key={lane.id} className={styles.lane} data-column={lane.id} aria-label={laneName(lane)}>
                  <header>
                    <LaneSign lane={lane} /><h2 className="cut">{laneName(lane)}</h2><span>{list.length}</span>
                    {roots.length > 0 && <NewButton projects={roots} status={lane.id} trigger={<IconButton icon="plus" size={22} tip={t('board.new_in', { status: laneName(lane) })} />} />}
                  </header>
                  <div className={styles.cards} data-cards>
                    {drawn.map((card) => (
                      <TreeCard key={card.id} tree={card.tree} project={several ? card.project : undefined} parent={parentOf(card)} work={card.work} sessions={card.sessions} first={card.id === firstId} onOpen={show} onContextMenu={openMenu} />
                    ))}
                    {drawn.length < list.length && <button type="button" className={styles.more} onClick={() => setMore(new Set([...more, lane.id]))}>{t('plan.more_tasks', { n: list.length - drawn.length })}</button>}
                  </div>
                </section>
              )
            })}
          </div>
          {cards.length > 0 && !shown.length && <div className={styles.nothing}><Empty icon="search" title={t('plan.nothing_found')}><Button onClick={() => setQuery('')}>{t('plan.show_all')}</Button></Empty></div>}
        </div>
      )}
      {menu}
      {editing && <Statuses lanes={lanes} cards={cards} onClose={() => setEditing(false)} />}
      {on && asking?.what === 'delete' && <DeleteTrees root={on.root} trees={asking.more ? [on.tree, ...asking.more] : [on.tree]} onClose={() => setAsking(null)} />}
      {on && asking?.what === 'links' && <Links root={on.root} tree={on.tree} onClose={() => setAsking(null)} />}
      {on && asking?.what === 'rename' && <RenameTree root={on.root} tree={on.tree} onClose={() => setAsking(null)} />}
    </>
  )
}
const NOWHERE: Record<string, string> = {}
const NONE: ReadonlySet<string> = new Set()
