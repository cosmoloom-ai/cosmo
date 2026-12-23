import { type KeyboardEvent, memo, useDeferredValue, useEffect, useRef, useState } from 'react'
import type { Requirement } from '../../../../core/pipeline'
import type { RequirementChange } from '../../../../shared/plan'
import type { TaskInfo } from '../../../../shared/tasks'
import { Button, IconButton } from '../../../kit/button'
import { Segments } from '../../../kit/choice'
import { Field, Labelled, TextArea } from '../../../kit/field'
import { Fold } from '../../../kit/fold'
import { Icon } from '../../../kit/icon'
import { Select } from '../../../kit/menu'
import { Tag } from '../../../kit/text'
import { attempt, toast } from '../../../kit/toasts'
import { useCommand } from '../../../lib/commands'
import { t, useLocale } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { usePlanAgent, WhoPicker } from '../who'
import type { PartProps } from './overview'
import { PartPage } from './part_page'
import styles from './requirements.module.css'

const PRIORITIES: readonly Requirement['priority'][] = ['must', 'should', 'could', 'wont']
const NO_TASKS: readonly TaskInfo[] = []
/** From here on a list needs a way to look for something. */
const SEARCH_FROM = 9

/** The requirements: what the software has to do, each with what shows that it does and the tasks that build it. */
/** With `first`, that one is open and in view. */
export function RequirementsPage({ root, state, stop, first: wantedId }: PartProps & { first?: string | undefined }) {
  const { requirements, uncovered } = state
  const [open, setOpen] = useState<string | null>(wantedId ?? null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (wantedId) list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(wantedId)}"]`)?.scrollIntoView({ block: 'center' })
  }, [wantedId])
  const [text, setText] = useState('')
  const [only, setOnly] = useState<'all' | 'uncovered'>('all')
  const [query, setQuery] = useState('')
  const wanted = useDeferredValue(query.trim().toLocaleLowerCase())
  const search = useRef<HTMLInputElement>(null)
  const tasks = useLive(live.tasks.list, root) ?? NO_TASKS
  const { who } = usePlanAgent()
  const isBusy = stop.job !== null && stop.job.state !== 'failed'
  const [first, setFirst] = useState(false)
  useCommand('view.find', () => search.current?.focus(), requirements.length >= SEARCH_FROM)

  const add = (): void => {
    const words = text.trim()
    if (!words) return
    setText('')
    void attempt(() => api.plan.addRequirement(root, words)).then((id) => id === undefined && setText(words))
  }
  const remove = async (id: string): Promise<void> => {
    const removed = await attempt(() => api.plan.removeRequirement(root, id))
    if (!removed) return
    if (open === id) setOpen(null)
    toast({ title: t('plan.requirement_removed', { id }), actions: [{ label: t('common.undo'), run: () => void attempt(() => api.plan.restoreRequirement(root, removed.requirement, removed.at)) }] })
  }
  const isNew = new Set(stop.review?.added)
  const before = new Map(stop.review?.changed.map((requirement) => [requirement.id, requirement]))
  const shown = requirements.filter((one) => (only === 'all' || uncovered.includes(one.id)) && (!wanted || `${one.id} ${one.text} ${one.acceptance}`.toLocaleLowerCase().includes(wanted)))
  const actions = { root, remove, setOpen }
  return (
    <PartPage root={root} stop={stop} controls={requirements.length > 0 && !isBusy && (
      <Button small kind="ghost" icon="refresh-cw" tip={t('plan.update_requirements_hint')} onClick={() => void attempt(() => api.plan.ask(root, { do: 'requirements' }, who))}>{t('plan.update')}</Button>
    )} foot={!isBusy && requirements.length > 0 && (state.tasks.todo + state.tasks.doing + state.tasks.review + state.tasks.done === 0 || uncovered.length > 0) && (
      <><Button kind="primary" onClick={() => void attempt(() => api.plan.ask(root, { do: 'tasks' }, who))}>{t(uncovered.length < requirements.length ? 'flow.cover' : 'plan.make_tasks')}</Button><WhoPicker /></>
    )}>
      <div className={styles.bar}>
        <Field className="grow" icon="plus" value={text} onChange={setText} onEnter={add} placeholder={t('plan.add_requirement')} aria-label={t('flow.add_req')} autoFocus={first} />
        {uncovered.length > 0 && uncovered.length < requirements.length && (
          <Segments value={only} onChange={setOnly} items={[{ value: 'all', label: t('plan.all') }, { value: 'uncovered', label: t('plan.without_task', { n: uncovered.length }) }]} />
        )}
        {requirements.length >= SEARCH_FROM && <Field ref={search} className={styles.search} icon="search" value={query} onChange={setQuery} onEscape={query ? () => setQuery('') : undefined} placeholder={t('plan.search')} aria-label={t('plan.search')} />}
      </div>
      <div ref={list} className={styles.list} onKeyDown={walk}>
        {shown.map((one) => (
          <Row
            key={one.id} requirement={one} open={open === one.id} isNew={isNew.has(one.id)} before={before.get(one.id)} uncovered={uncovered.includes(one.id)}
            tasks={open === one.id ? tasks.filter((task) => task.requirements.includes(one.id)) : NO_TASKS} {...actions}
          />
        ))}
        {stop.review?.removed.map((one) => <p key={one.id} className={styles.removed}><code>{one.id}</code><s>{one.text}</s></p>)}
      </div>
      {!requirements.length && !isBusy && (
        <div className={styles.none}>
          <p>{t(state.intent.trim() ? 'plan.requirements_hint' : 'plan.intent_first')}</p>
          <div className="row gap6">
            {state.intent.trim()
              ? <><Button kind="primary" onClick={() => void attempt(() => api.plan.ask(root, { do: 'requirements' }, who))}>{t('plan.derive')}</Button><WhoPicker /></>
              : <Button kind="primary" onClick={() => goTo({ place: 'plan', view: 'overview', item: 'intent' })}>{t('plan.write_intent')}</Button>}
            {!first && <Button kind="ghost" onClick={() => setFirst(true)}>{t('plan.by_hand')}</Button>}
          </div>
        </div>
      )}
      {requirements.length > 0 && !shown.length && <p className={styles.none}>{t('plan.nothing_found')}</p>}
    </PartPage>
  )
}

/** Up and down go from one to the next. */
function walk(event: KeyboardEvent<HTMLElement>): void {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  const at = (event.target as HTMLElement).closest<HTMLElement>('[data-row]')
  if (!step || !at) return
  event.preventDefault()
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-row]')]
  rows[rows.indexOf(at) + step]?.focus()
}

interface RowProps {
  root: string
  requirement: Requirement
  open: boolean
  isNew: boolean
  before: Requirement | undefined
  uncovered: boolean
  tasks: readonly TaskInfo[]
  remove: (id: string) => Promise<void>
  setOpen: (id: string | null) => void
}

const Row = memo(function Row({ root, requirement, open, isNew, before, uncovered, tasks, remove, setOpen }: RowProps) {
  useLocale()
  const { id, text, priority, kind } = requirement
  const byKey = (event: KeyboardEvent): void => {
    if ((event.key !== 'Delete' && event.key !== 'Backspace') || event.repeat) return
    event.preventDefault()
    void remove(id)
  }
  return (
    <article className={styles.requirement} data-open={open || undefined} data-id={id}>
      <button type="button" className={styles.head} data-row aria-expanded={open} onClick={(event) => { event.currentTarget.focus(); setOpen(open ? null : id) }} onKeyDown={byKey}>
        <code>{id}</code>
        {open ? <span className="grow" /> : <span className={styles.text}>{text}</span>}
        {isNew && <Tag tone="ok">{t('plan.new')}</Tag>}
        {before && <Tag tone="info">{t('plan.changed')}</Tag>}
        {kind === 'non_functional' && <Tag>{t('flow.non_functional')}</Tag>}
        {priority !== 'must' && <span className={styles.priority}>{t(`flow.${priority}`)}</span>}
        {uncovered && <span className={styles.uncovered} data-tip={t('flow.no_task')} role="img" aria-label={t('flow.no_task')} />}
      </button>
      <Fold open={open}><Edit root={root} requirement={requirement} before={before} tasks={tasks} onRemove={() => void remove(id)} /></Fold>
    </article>
  )
})

/** What one says, saved when the user leaves a field. */
function Edit({ root, requirement, before, tasks, onRemove }: { root: string; requirement: Requirement; before: Requirement | undefined; tasks: readonly TaskInfo[]; onRemove: () => void }) {
  const { id, kind, priority } = requirement
  const [text, setText] = useState(requirement.text)
  const [acceptance, setAcceptance] = useState(requirement.acceptance)
  const change = (next: RequirementChange): void => void attempt(() => api.plan.editRequirement(root, id, next), t('plan.not_saved'))
  return (
    <div className={styles.edit}>
      {before && before.text !== requirement.text && <p className={styles.before}>{t('plan.said_before', { text: before.text })}</p>}
      <TextArea autoFocus rows={2} maxRows={10} value={text} onChange={setText} onBlur={() => text.trim() && text !== requirement.text && change({ text: text.trim() })} aria-label={t('flow.step_reqs')} />
      <Labelled label={t('flow.acceptance')}>
        <TextArea rows={2} maxRows={12} value={acceptance} onChange={setAcceptance} onBlur={() => acceptance !== requirement.acceptance && change({ acceptance: acceptance.trim() })} placeholder={t('flow.acceptance_placeholder')} />
      </Labelled>
      <div className="row gap8 wrap">
        <Select className={styles.pick} name={t('plan.priority')} value={priority} onChange={(next) => change({ priority: next })} options={PRIORITIES.map((value) => ({ value, label: t(`flow.${value}`) }))} />
        <Select className={styles.pick} name={t('plan.kind')} value={kind} onChange={(next) => change({ kind: next })} options={(['functional', 'non_functional'] as const).map((value) => ({ value, label: t(`flow.${value}`) }))} />
        <span className="grow" />
        <IconButton icon="trash" tip={t('common.remove')} onClick={onRemove} />
      </div>
      {tasks.length > 0 && (
        <div className={styles.tasks}>
          {tasks.map((task) => <button type="button" key={task.id} onClick={() => goTo({ place: 'plan', view: 'tasks', item: task.id })}><Icon name={task.status === 'done' ? 'circle-check' : 'circle'} size={13} /><span className="cut">{task.title}</span><small>{t(`status.${task.status}`)}</small></button>)}
        </div>
      )}
    </div>
  )
}
