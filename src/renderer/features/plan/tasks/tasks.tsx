import { type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TaskInfo, TaskStatus } from '../../../../shared/tasks'
import type { Work } from '../../../../shared/work'
import { PageHead } from '../../../app/page_head'
import { Button, IconButton } from '../../../kit/button'
import { Segments } from '../../../kit/choice'
import { Field } from '../../../kit/field'
import { useGlide } from '../../../kit/glide'
import { Icon } from '../../../kit/icon'
import { useLeave } from '../../../kit/leave'
import { Menu, MenuItem, MenuLine, MenuTitle, useContextMenu } from '../../../kit/menu'
import { Empty } from '../../../kit/text'
import { useToastLift } from '../../../kit/toast_lift'
import { attempt } from '../../../kit/toasts'
import { useCommand } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import { api, live, useLive, useLiveState } from '../../../lib/ipc'
import { agentOf, useAgents } from '../../agents/agents'
import { useCrews } from '../../crews/crews'
import { answerByKey } from '../../work/asks'
import { openWork, speaker, useWork } from '../../work/work'
import { counted } from '../overview/names'
import type { ViewProps } from '../plan'
import shared from '../plan.module.css'
import { usePlanAgent, WhoPicker } from '../who'
import { moveTasks, removeTasks, showTask, startTasks } from './actions'
import { TaskCard } from './card'
import { TaskPanel } from './detail'
import { dragCards } from './drag'
import { ImportDialog } from './import_dialog'
import { canStart, COLUMNS, type Filter, indexOf, isFiltering, matches, neighbour, NO_FILTER, ownerOf, workOf } from './model'
import { OwnerMenu } from './owner'
import styles from './tasks.module.css'

const NO_RUNS: Readonly<Record<string, string[]>> = {}
const NO_WORK: readonly Work[] = []
/** Cards of a column that are drawn before the user asks for more. */
const SHOWN = 100
const LOOK = 'cosmo.tasks.look'
type Look = 'board' | 'list'

/** The tasks of the plan by where they stand, with who works on each. */
export function Tasks({ root, item, head }: ViewProps) {
  const { value: tasks, error } = useLiveState(live.tasks.list, root)
  const runs = useLive(live.tasks.runs, root) ?? NO_RUNS
  const work = useWork() ?? NO_WORK
  const byId = useMemo(() => indexOf(work, root), [work, root])
  const [look, setLook] = useState<Look>(() => (localStorage.getItem(LOOK) === 'list' ? 'list' : 'board'))
  const [filter, setFilter] = useState<Filter>(NO_FILTER)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [adding, setAdding] = useState<TaskStatus | null>(null)
  const [importing, setImporting] = useState(false)
  const [more, setMore] = useState<ReadonlySet<TaskStatus>>(new Set())
  /** Where dragged cards went, until the list says so itself. */
  const [placed, setPlaced] = useState<{ ids: string[]; status: TaskStatus; before: string | null; over: readonly TaskInfo[] } | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const text = useDeferredValue(filter.text)
  const board = useGlide<HTMLDivElement>(`${look} ${text} ${filter.ready} ${filter.owner} ${filter.requirement}`)

  if (placed && placed.over !== tasks) setPlaced(null)
  const all = useMemo(() => (tasks && placed && placed.over === tasks ? reordered(tasks, placed) : tasks), [tasks, placed])
  const shown = useMemo(() => (all ?? []).filter((task) => matches(task, { ...filter, text })), [all, filter, text])
  const columns = useMemo(() => COLUMNS.map((status) => shown.filter((task) => task.status === status)), [shown])
  const on = item ? all?.find(({ id }) => id === item) : undefined

  useCommand('view.find', () => search.current?.focus())
  useEffect(() => {
    if (tasks && item && !tasks.some(({ id }) => id === item)) showTask(undefined)
  }, [tasks, item])

  const focusTask = (id: string | null | undefined): void => {
    const card = id && board.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`)
    if (card) return card.focus()
    // It is further down its column than what is drawn.
    const at = columns.findIndex((list) => list.some((task) => task.id === id))
    if (at >= 0) setMore((before) => (before.has(COLUMNS[at]!) ? before : new Set([...before, COLUMNS[at]!])))
  }
  /** The card the keyboard is on. One that moves to another column is drawn anew there, and gets the keyboard back; so does a new one that comes a moment later. */
  const kept = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (kept.current && document.activeElement === document.body) focusTask(kept.current)
  }, [columns, more])
  const keep = ({ target }: FocusEvent<HTMLElement>): void => {
    kept.current = target.closest<HTMLElement>('[data-task]')?.dataset.task ?? null
  }
  const toggle = (id: string): void => setPicked((before) => {
    const next = new Set(before)
    if (!next.delete(id)) next.add(id)
    return next
  })
  const last = useRef<string | null>(null)
  const pick = useCallback((event: MouseEvent, id: string): void => {
    if (event.metaKey || event.ctrlKey) toggle(id)
    else if (event.shiftKey && last.current) {
      const ids = [...board.current!.querySelectorAll<HTMLElement>('[data-task]')].map((card) => card.dataset.task!)
      const [from, to] = [ids.indexOf(last.current), ids.indexOf(id)].sort((a, b) => a - b) as [number, number]
      setPicked((before) => new Set([...before, ...ids.slice(Math.max(0, from), to + 1)]))
    } else {
      setPicked((before) => (before.size ? new Set() : before))
      showTask(id)
    }
    last.current = id
  }, [])

  const chosen = shown.filter(({ id }) => picked.has(id))
  const workFor = (id: string): Work | null => workOf(id, runs, byId)
  const start = (list: readonly TaskInfo[]): void => startTasks(root, list.filter((task) => canStart(task, workFor(task.id))), list.length === 1)
  const targets = (id: string): string[] => (picked.has(id) ? chosen.map((task) => task.id) : [id])

  const [menu, openMenu] = useContextMenu<string>((id) => {
    const ids = targets(id)
    const task = all?.find((one) => one.id === id)
    const session = workFor(id)
    if (!task) return null
    return (
      <>
        {ids.length === 1 && session && <MenuItem icon="message-square" onClick={() => openWork(speaker(session))}>{t('plan.open_session')}</MenuItem>}
        {canStart(task, session) && <MenuItem icon="play" trail={<kbd>S</kbd>} onClick={() => start((all ?? []).filter((one) => ids.includes(one.id)))}>{ids.length > 1 ? t('plan.run_checked', { n: ids.length }) : t(session ? 'plan.restart_task' : 'plan.start')}</MenuItem>}
        <MenuItem icon="square-check" trail={<kbd>X</kbd>} onClick={() => toggle(id)}>{t(picked.has(id) ? 'plan.unpick' : 'plan.pick')}</MenuItem>
        <MenuLine />
        <MenuTitle>{t('tasks.status')}</MenuTitle>
        {COLUMNS.map((status, n) => <MenuItem key={status} checked={task.status === status} trail={<kbd>{n + 1}</kbd>} onClick={() => void moveTasks(root, ids, status)}>{t(`status.${status}`)}</MenuItem>)}
        <MenuLine />
        <MenuItem icon="trash" danger onClick={() => void removeTasks(root, ids)}>{t('common.remove')}</MenuItem>
      </>
    )
  })

  const byKey = (event: KeyboardEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement
    if (/^(input|textarea)$/i.test(target.tagName) || target.closest('[popover], dialog') || event.metaKey || event.ctrlKey) return
    const at = target.closest<HTMLElement>('[data-task]')?.dataset.task ?? null
    const task = all?.find(({ id }) => id === at)
    // A key that is held walks, and does nothing else: it would delete one task after the other, or answer the next question, too.
    if (event.repeat && !event.key.startsWith('Arrow')) return target.tagName === 'BUTTON' ? undefined : event.preventDefault()
    const session = at ? workFor(at) : null
    if (session) answerByKey(event, speaker(session), speaker(session).asks[0], false)
    if (event.defaultPrevented) return
    const done = (run: () => void): void => {
      event.preventDefault()
      run()
    }
    if (event.key.startsWith('Arrow')) {
      if (event.altKey && task && at && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) return done(() => shift(task, event.key === 'ArrowDown' ? 1 : -1))
      const lanes = look === 'board' ? columns : [columns.flat()]
      const next = neighbour(lanes, at, event.key)
      return done(() => {
        focusTask(next)
        if (item && next) showTask(next)
      })
    }
    if (event.altKey) return
    if (event.key === 'Escape') return done(() => (picked.size ? setPicked(new Set()) : item ? showTask(undefined) : undefined))
    if (event.key.toLowerCase() === 'n') return done(() => setAdding(task?.status ?? 'todo'))
    if (!task || !at || target.tagName === 'BUTTON') return
    if (event.key === 'Enter') return done(() => showTask(at))
    if (event.key === ' ' || event.key.toLowerCase() === 'x') return done(() => toggle(at))
    if (event.key.toLowerCase() === 's') return done(() => start((all ?? []).filter(({ id }) => targets(at).includes(id))))
    const status = COLUMNS[Number(event.key) - 1]
    if (status) return done(() => void moveTasks(root, targets(at), status))
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const lane = columns.find((tasks) => tasks.includes(task)) ?? []
      const next = lane[lane.indexOf(task) + 1] ?? lane[lane.indexOf(task) - 1]
      return done(() => void removeTasks(root, targets(at)).then(() => focusTask(next?.id)))
    }
  }
  /** One place up or down in its column. */
  const shift = (task: TaskInfo, by: 1 | -1): void => {
    const lane = (all ?? []).filter(({ status }) => status === task.status)
    const at = lane.indexOf(task) + by
    if (at < 0 || at >= lane.length) return
    void drop([task.id], task.status, by > 0 ? (lane[at + 1]?.id ?? null) : lane[at]!.id).then(() => focusTask(task.id))
  }
  const drop = async (ids: string[], status: TaskStatus, before: string | null): Promise<void> => {
    if (tasks) setPlaced({ ids, status, before, over: tasks })
    await moveTasks(root, ids, status, before)
  }
  const grab = (event: PointerEvent<HTMLElement>): void => dragCards<TaskStatus>(event, picked, (ids, status, before) => {
    // The last one that is drawn is not the last of a long column.
    const lane = columns[COLUMNS.indexOf(status)]!.filter(({ id }) => !ids.includes(id))
    void drop(ids, status, before ?? (more.has(status) ? null : (lane[SHOWN]?.id ?? null)))
  })
  const show = (next: Look): void => {
    setLook(next)
    localStorage.setItem(LOOK, next)
  }

  const controls = (
    <>
      {tasks && tasks.length > 0 && <Segments label={t('plan.show_as')} value={look} onChange={show} items={[{ value: 'board', icon: 'square-kanban', tip: t('plan.board') }, { value: 'list', icon: 'rows-3', tip: t('plan.list') }]} />}
      <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('work.actions')} />}>
        <MenuItem icon="import" onClick={() => setImporting(true)}>{t('plan.import')}</MenuItem>
        {tasks && tasks.length > 0 && <MenuItem icon="square-check" onClick={() => setPicked(new Set(columns[0]!.map(({ id }) => id)))}>{t('plan.pick_todo')}</MenuItem>}
      </Menu>
      <Button small kind={tasks?.length ? 'primary' : 'secondary'} icon="plus" tip="N" onClick={() => setAdding('todo')}>{t('plan.new_task')}</Button>
    </>
  )
  const props = (task: TaskInfo, first: boolean) => ({ root, task, work: workFor(task.id), open: item === task.id, picked: picked.has(task.id), first, onPick: pick, onContextMenu: openMenu })
  const firstId = columns.find((tasks) => tasks.length > 0)?.[0]?.id

  return (
    <>
      <PageHead controls={controls}>{head}</PageHead>
      {error && !tasks && <div className={shared.empty}><Empty icon="circle-alert" title={t('plan.tasks_unreadable')} hint={error.message} /></div>}
      {tasks?.length === 0 && adding === null && <NoTasks root={root} onAdd={() => setAdding('todo')} onImport={() => setImporting(true)} />}
      {tasks && (tasks.length > 0 || adding !== null) && (
        <div className={styles.split} onKeyDown={byKey}>
          <div className={styles.main}>
            {tasks.length > 0 && <Filters root={root} tasks={tasks} filter={filter} onChange={setFilter} search={search} onDone={() => focusTask(firstId)} />}
            <div ref={board} className={look === 'board' ? styles.board : styles.rows} role="listbox" aria-multiselectable onFocus={keep} aria-label={t('flow.step_tasks')} onPointerDown={(event) => { if (!(event.target as HTMLElement).closest('[data-task]')) kept.current = null; if (look === 'board') grab(event) }}>
              {COLUMNS.map((status, n) => {
                const list = columns[n]!
                const drawn = more.has(status) ? list : list.slice(0, SHOWN)
                if (look === 'list' && !list.length && adding !== status) return null
                return (
                  <section key={status} className={styles.column} data-column={status} data-lane={status} aria-label={t(`status.${status}`)}>
                    <header>
                      <h2>{t(`status.${status}`)}</h2><span>{list.length}</span>
                      <IconButton icon="plus" size={22} tip={t('plan.new_in', { status: t(`status.${status}`) })} onClick={() => setAdding(status)} />
                    </header>
                    {adding === status && <NewTask root={root} status={status} onClose={(id) => { setAdding(null); if (id) { kept.current = id; requestAnimationFrame(() => focusTask(id)) } }} />}
                    <div className={styles.cards} data-cards>
                      {drawn.map((task) => <TaskCard key={task.id} {...props(task, task.id === firstId)} row={look === 'list'} />)}
                      {drawn.length < list.length && <button type="button" className={styles.more} onClick={() => setMore(new Set([...more, status]))}>{t('plan.more_tasks', { n: list.length - drawn.length })}</button>}
                    </div>
                  </section>
                )
              })}
              {tasks.length > 0 && !shown.length && <div className={styles.nothing}><Empty icon="search" title={t('plan.nothing_found')}><Button onClick={() => setFilter(NO_FILTER)}>{t('plan.show_all')}</Button></Empty></div>}
            </div>
            {chosen.length > 0 && (
              <Picked label={t('plan.n_checked', { n: chosen.length })}>
                <b>{t('plan.n_checked', { n: chosen.length })}</b>
                <OwnerMenu root={root} value={null} onChange={(owner) => void attempt(() => api.tasks.assign(root, chosen.map(({ id }) => id), owner))} trigger={<Button small kind="ghost">{t('plan.assign')}</Button>} />
                <Button small kind="ghost" onClick={() => void removeTasks(root, chosen.map(({ id }) => id)).then(() => setPicked(new Set()))}>{t('common.remove')}</Button>
                {chosen.some((task) => canStart(task, workFor(task.id))) && <Button small kind="primary" icon="play" onClick={() => { start(chosen); setPicked(new Set()) }}>{t('plan.run_checked', { n: chosen.filter((task) => canStart(task, workFor(task.id))).length })}</Button>}
                <IconButton icon="x" size={24} tip={t('plan.clear_checked')} onClick={() => setPicked(new Set())} />
              </Picked>
            )}
          </div>
          {on && <TaskPanel key={on.id} root={root} task={on} all={tasks} runs={runs[on.id] ?? []} byId={byId} onStart={() => start([on])} />}
        </div>
      )}
      {menu}
      {importing && <ImportDialog root={root} onClose={() => setImporting(false)} />}
    </>
  )
}

/** What can be done with the picked ones, at the foot of the page. */
const Picked = ({ label, children }: { label: string; children: ReactNode }) => <div ref={useLeave(useToastLift<HTMLDivElement>())} className={styles.picked} role="toolbar" aria-label={label}>{children}</div>

function reordered(tasks: readonly TaskInfo[], { ids, status, before }: { ids: string[]; status: TaskStatus; before: string | null }): TaskInfo[] {
  const moved = tasks.filter(({ id }) => ids.includes(id)).map((task) => ({ ...task, status }))
  const rest = tasks.filter(({ id }) => !ids.includes(id))
  const at = rest.findIndex(({ id }) => id === before)
  return at < 0 ? [...rest, ...moved] : [...rest.slice(0, at), ...moved, ...rest.slice(at)]
}

/** A new task in its column: Enter saves it and asks for the next one. */
function NewTask({ root, status, onClose }: { root: string; status: TaskStatus; onClose: (last: string | null) => void }) {
  const [title, setTitle] = useState('')
  /** The id of the last one, once it is saved. */
  const last = useRef<Promise<string | null>>(Promise.resolve(null))
  const add = (): void => {
    const words = title.trim()
    if (!words) return
    setTitle('')
    last.current = attempt(() => api.tasks.add(root, [{ title: words, status }])).then((ids) => {
      if (!ids) setTitle(words)
      return ids?.[0] ?? null
    })
  }
  const close = (): void => void last.current.then(onClose)
  return (
    <Field
      autoFocus className={styles.new} value={title} onChange={setTitle} placeholder={t('plan.new_task_placeholder')} aria-label={t('tasks.new')} onEnter={add} onEscape={close}
      onBlur={() => { add(); close() }}
    />
  )
}

interface FiltersProps {
  root: string
  tasks: readonly TaskInfo[]
  filter: Filter
  onChange: (filter: Filter) => void
  search: React.RefObject<HTMLInputElement | null>
  onDone: () => void
}

function Filters({ root, tasks, filter, onChange, search, onDone }: FiltersProps) {
  const agents = useAgents()
  const crews = useCrews(root)
  const owners = [...new Set(tasks.map(ownerOf))].sort()
  const requirements = [...new Set(tasks.flatMap((task) => task.requirements))].sort()
  const nameOf = (owner: string): string => (owner === 'none' ? t('plan.no_owner') : owner.startsWith('crew:') ? (crews?.find(({ id }) => id === owner.slice(5))?.name ?? t('plan.crew_gone')) : (agentOf(agents, owner.slice(6))?.name ?? owner.slice(6)))
  const chips = [filter.ready && { label: t('plan.ready_only'), clear: { ready: false } }, filter.owner && { label: nameOf(filter.owner), clear: { owner: null } }, filter.requirement && { label: filter.requirement, clear: { requirement: null } }].filter((chip) => !!chip)
  return (
    <div className={styles.filters}>
      <Field ref={search} small icon="search" value={filter.text} onChange={(text) => onChange({ ...filter, text })} onEnter={onDone} onEscape={() => (filter.text ? onChange({ ...filter, text: '' }) : onDone())} placeholder={t('plan.filter')} aria-label={t('plan.filter')} />
      {chips.map(({ label, clear }) => <button type="button" key={label} className={styles.chip} onClick={() => onChange({ ...filter, ...clear })}>{label}<Icon name="x" size={11} /></button>)}
      <Menu trigger={<IconButton icon="list-filter" size={26} tip={t('plan.filter_by')} pressed={isFiltering({ ...filter, text: '' })} />}>
        <MenuItem icon="play" checked={filter.ready} onClick={() => onChange({ ...filter, ready: !filter.ready })}>{t('plan.ready_only')}</MenuItem>
        {owners.length > 1 && <><MenuTitle>{t('tasks.who')}</MenuTitle>{owners.map((owner) => <MenuItem key={owner} checked={filter.owner === owner} onClick={() => onChange({ ...filter, owner: filter.owner === owner ? null : owner })}>{nameOf(owner)}</MenuItem>)}</>}
        {requirements.length > 0 && <><MenuTitle>{t('flow.step_reqs')}</MenuTitle>{requirements.map((id) => <MenuItem key={id} checked={filter.requirement === id} onClick={() => onChange({ ...filter, requirement: filter.requirement === id ? null : id })}>{id}</MenuItem>)}</>}
      </Menu>
    </div>
  )
}

function NoTasks({ root, onAdd, onImport }: { root: string; onAdd: () => void; onImport: () => void }) {
  const state = useLive(live.plan.state, root)
  const job = useLive(live.plan.jobs, root)?.find(({ part }) => part === 'tasks')
  const { who, name } = usePlanAgent()
  if (job && job.state !== 'failed') return <div className={shared.empty}><Empty icon="sparkles" title={t('plan.writing_tasks', { agent: name })} /></div>
  const count = state?.requirements.length ?? 0
  return (
    <div className={shared.empty}>
      <Empty icon="list-checks" title={t('tasks.empty')} hint={count ? counted('plan.tasks_from', count) : t('plan.tasks_empty_hint')}>
        <div className={shared.start}>
          {count > 0 && <><Button kind="primary" onClick={() => void attempt(() => api.plan.ask(root, { do: 'tasks' }, who))}>{t('plan.make_tasks')}</Button><WhoPicker /></>}
          <Button kind={count ? 'ghost' : 'primary'} onClick={onAdd}>{t('tasks.new')}</Button>
          <Button kind="ghost" onClick={onImport}>{t('plan.import')}</Button>
        </div>
      </Empty>
    </div>
  )
}
