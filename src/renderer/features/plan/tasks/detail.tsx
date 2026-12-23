import { type ReactNode, useState } from 'react'
import type { TaskChange, TaskInfo, TaskStatus } from '../../../../shared/tasks'
import type { Work } from '../../../../shared/work'
import { Button, IconButton } from '../../../kit/button'
import { CheckBox, Segments } from '../../../kit/choice'
import { Field } from '../../../kit/field'
import { Icon } from '../../../kit/icon'
import { useLeave } from '../../../kit/leave'
import { Menu, MenuItem, Select } from '../../../kit/menu'
import { SavedArea } from '../../../kit/setting'
import { AgentGlyph, StatusDot } from '../../../kit/status'
import { useToastLift } from '../../../kit/toast_lift'
import { attempt } from '../../../kit/toasts'
import { ago, t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { showRequirement } from '../overview/overview'
import { AgentPicker } from '../../agents/picker'
import { AskAnswers, AskText } from '../../work/asks'
import { openWork, saying, speaker } from '../../work/work'
import { moveTasks, removeTasks, showTask } from './actions'
import { canStart, COLUMNS } from './model'
import { OwnerMenu, useOwner } from './owner'
import styles from './detail.module.css'

interface PanelProps {
  root: string
  task: TaskInfo
  all: readonly TaskInfo[]
  /** Its sessions, the latest first. */
  runs: readonly string[]
  byId: ReadonlyMap<string, Work>
  onStart: () => void
}

/** Everything about one task, beside the others. What is written is saved when the keyboard leaves the field. */
export function TaskPanel({ root, task, all, runs, byId, onStart }: PanelProps) {
  const { id, status, criteria, requirements, needs, source, placement } = task
  const known = useLive(live.plan.state, root)?.requirements ?? []
  const owner = useOwner(root, task)
  const sessions = runs.flatMap((run) => byId.get(run) ?? [])
  const work = sessions[0] ?? null
  const edit = (change: TaskChange): void => void attempt(() => api.tasks.edit(root, id, change), t('plan.not_saved'))
  const free = all.filter((other) => other.id !== id && !needs.includes(other.id))
  const mayStart = canStart(task, work)
  return (
    <aside ref={useLeave<HTMLElement>()} className={styles.panel} aria-label={task.title} data-testid="task-panel" onKeyDown={(event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.stopPropagation()
      showTask(undefined)
    }}>
      <header className={styles.head}>
        <Select bare name={t('tasks.status')} value={status} onChange={(next: TaskStatus) => void moveTasks(root, [id], next)} options={COLUMNS.map((value) => ({ value, label: t(`status.${value}`) }))} />
        <span className="grow" />
        <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('work.actions')} />}><MenuItem icon="trash" danger onClick={() => void removeTasks(root, [id])}>{t('common.remove')}</MenuItem></Menu>
        <IconButton icon="x" tip={t('common.close')} onClick={() => showTask(undefined)} />
      </header>
      <div className={styles.body}>
        <SavedArea bare className={styles.title} rows={1} maxRows={6} value={task.title} onSave={(title) => title.trim() && edit({ title: title.replace(/\s*\n\s*/g, ' ').trim() })} placeholder={t('tasks.title_placeholder')} aria-label={t('tasks.title_placeholder')} />
        {work && (work.live || status !== 'done') && <Session work={speaker(work)} />}
        <SavedArea bare rows={1} maxRows={40} value={task.detail} onSave={(detail) => edit({ detail })} placeholder={t('plan.detail_placeholder')} aria-label={t('plan.detail')} />

        <Part title={t('plan.done_means')}>
          {criteria.map((criterion, at) => (
            <div key={`${at} ${criterion.text}`} className={styles.criterion}>
              <CheckBox name={criterion.text} on={criterion.met} onChange={(met) => edit({ criteria: criteria.map((one, n) => (n === at ? { ...one, met } : one)) })} />
              <SavedArea bare rows={1} maxRows={6} value={criterion.text} aria-label={t('plan.criterion')} onSave={(text) => edit({ criteria: text.trim() ? criteria.map((one, n) => (n === at ? { ...one, text: text.trim() } : one)) : criteria.filter((_, n) => n !== at) })} />
              <IconButton icon="x" size={22} tip={t('common.remove')} onClick={() => edit({ criteria: criteria.filter((_, n) => n !== at) })} />
            </div>
          ))}
          <AddLine placeholder={t('plan.add_criterion')} onAdd={(text) => edit({ criteria: [...criteria, { text, met: false }] })} />
        </Part>

        <Part title={t('tasks.who')}>
          <div className={styles.line}>
            <OwnerMenu root={root} value={task} onChange={(next) => void attempt(() => api.tasks.assign(root, [id], next))} trigger={<button type="button" className={styles.owner}>{owner.glyph}<span className="cut">{owner.name}</span>{!task.crew && !task.agent && <small>{t('plan.usual')}</small>}<Icon name="chevron-down" size={12} /></button>} />
            {task.agent && <AgentPicker value={task.agent} onChange={(agent) => void attempt(() => api.tasks.assign(root, [id], { agent }))} trigger={<IconButton icon="sliders-horizontal" tip={t('plan.model_and_mode')} />} />}
          </div>
          <Segments label={t('tasks.where')} value={placement} onChange={(next) => edit({ placement: next })} items={[{ value: 'worktree', label: t('tasks.worktree'), tip: t('plan.worktree_hint') }, { value: 'main', label: t('plan.in_folder'), tip: t('plan.in_folder_hint') }]} />
        </Part>

        <Part title={t('plan.comes_after')} add={free.length > 0 && <AddFrom tip={t('plan.add_need')} options={free.map((other) => ({ id: other.id, label: other.title }))} onAdd={(other) => edit({ needs: [...needs, other] })} />}>
          {needs.map((need) => {
            const other = all.find((one) => one.id === need)
            return (
              <div key={need} className={styles.link}>
                <button type="button" onClick={() => showTask(need)}><Icon name={other?.status === 'done' ? 'circle-check' : 'circle'} size={13} /><span className="cut">{other?.title ?? need}</span></button>
                <IconButton icon="x" size={22} tip={t('common.remove')} onClick={() => edit({ needs: needs.filter((one) => one !== need) })} />
              </div>
            )
          })}
        </Part>

        <Part title={t('flow.step_reqs')} add={known.some((one) => !requirements.includes(one.id)) && <AddFrom tip={t('plan.add_link')} options={known.filter((one) => !requirements.includes(one.id)).map((one) => ({ id: one.id, label: one.text, code: true }))} onAdd={(one) => edit({ requirements: [...requirements, one] })} />}>
          {requirements.map((one) => (
            <div key={one} className={styles.link}>
              <button type="button" onClick={() => showRequirement(one)}><code>{one}</code><span className="cut">{known.find((requirement) => requirement.id === one)?.text ?? ''}</span></button>
              <IconButton icon="x" size={22} tip={t('common.remove')} onClick={() => edit({ requirements: requirements.filter((other) => other !== one) })} />
            </div>
          ))}
        </Part>

        {sessions.length > 1 && (
          <Part title={t('plan.sessions')}>
            {sessions.slice(1).map((one) => <div key={one.id} className={styles.link}><button type="button" onClick={() => openWork(one)}><AgentGlyph agent={one.agent} size={13} /><span className="cut">{one.branch ?? saying(one)}</span><small>{ago(one.since)}</small></button></div>)}
          </Part>
        )}
        {source && <Part title={t('tasks.source')}><SourceLink source={source} /></Part>}
      </div>
      {mayStart && (
        <Foot>
          {task.waits.length > 0 && <span className={styles.waits}><Icon name="hourglass" size={13} />{t('plan.waits_for', { title: all.find((other) => other.id === task.waits[0])?.title ?? '' })}</span>}
          <span className="grow" />
          {work
            ? <Button icon="rotate-ccw" onClick={() => void attempt(() => api.tasks.restart(root, id))}>{t('plan.restart_task')}</Button>
            : <Button kind="primary" icon="play" onClick={onStart}>{t(task.waits.length ? 'plan.start_anyway' : 'plan.start')}</Button>}
        </Foot>
      )}
    </aside>
  )
}

/** Messages keep above it: they would lie on the button that starts the task. */
const Foot = ({ children }: { children: ReactNode }) => <footer ref={useToastLift<HTMLElement>()} className={styles.foot}>{children}</footer>

function Part({ title, add, children }: { title: string; add?: ReactNode; children?: ReactNode }) {
  return <section className={styles.part}><h3>{title}{add}</h3>{children}</section>
}

/** What its agent does or asks, and the way to it. */
function Session({ work }: { work: Work }) {
  const ask = work.asks[0]
  return (
    <div className={styles.session} data-turn={ask ? '' : undefined}>
      <button type="button" onClick={() => openWork(work)}><StatusDot status={work.status} label={t(`work.status.${work.status}`)} /><AgentGlyph agent={work.agent} size={14} /><span className="cut">{saying(work)}</span><small>{ago(work.since)}</small><Icon name="chevron-right" size={13} /></button>
      {ask && <div className={styles.ask}><AskText work={work} ask={ask} /><footer><AskAnswers work={work} ask={ask} small /></footer></div>}
    </div>
  )
}

function AddLine({ placeholder, onAdd }: { placeholder: string; onAdd: (text: string) => void }) {
  const [text, setText] = useState('')
  const add = (): void => {
    if (text.trim()) onAdd(text.trim())
    setText('')
  }
  return <Field small bare icon="plus" value={text} onChange={setText} onEnter={add} onBlur={add} placeholder={placeholder} aria-label={placeholder} className={styles.add} />
}

const MOST = 200

function AddFrom({ tip, options, onAdd }: { tip: string; options: readonly { id: string; label: string; code?: boolean }[]; onAdd: (id: string) => void }) {
  const [query, setQuery] = useState('')
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const shown = options.filter(({ id, label }) => words.every((word) => `${id} ${label}`.toLocaleLowerCase().includes(word))).slice(0, MOST)
  return (
    <Menu align="end" onOpenChange={() => setQuery('')} trigger={<IconButton icon="plus" size={22} tip={tip} />}>
      {options.length > 8 && <Field bare small icon="search" value={query} onChange={setQuery} aria-label={t('plan.search')} placeholder={t('plan.search')} className={styles.find} />}
      {shown.map(({ id, label, code }) => <MenuItem key={id} hint={code ? label : undefined} onClick={() => onAdd(id)}>{code ? id : label || t('tasks.untitled')}</MenuItem>)}
    </Menu>
  )
}

/** Where it came from: an address opens in the browser, a file in the editor. */
function SourceLink({ source }: { source: string }) {
  const isLink = /^https?:\/\//i.test(source)
  const open = (): void => (isLink ? void api.app.openLink(source) : source.startsWith('.cosmo/ui/') ? goTo({ place: 'plan', view: 'screens', item: source.replace(/^\.cosmo\/ui\/|\.html$/g, '') }) : goTo({ place: 'code', file: source }))
  return <div className={styles.link}><button type="button" onClick={open}><Icon name={isLink ? 'external-link' : 'file-text'} size={13} /><span className="cut">{source.replace(/^https?:\/\/(www\.)?/, '')}</span></button></div>
}
