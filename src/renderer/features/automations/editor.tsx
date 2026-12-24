import { type ReactNode, useEffect, useState } from 'react'
import { buildRrule, describe, parseTime, type Preset } from '../../../core/automations/schedule'
import type { AutomationDraft, Pace, SchedulePreview } from '../../../shared/automations'
import { Button } from '../../kit/button'
import { Segments, Switch } from '../../kit/choice'
import { Dialog } from '../../kit/dialog'
import { Field, Labelled, TextArea } from '../../kit/field'
import { Fold } from '../../kit/fold'
import { Icon } from '../../kit/icon'
import { Select } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { near } from '../../lib/days'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { agentOf, offered, useAgents } from '../agents/agents'
import { ModelPick } from '../agents/picks'
import { useWorkspaces } from '../workspaces/workspaces'
import type { Editing } from './automations'
import styles from './automations.module.css'
import { runNow } from './one'
import { DAYS, two } from './words'

type Kind = Preset | 'custom'
const KINDS: readonly Kind[] = ['hourly', 'daily', 'weekdays', 'weekly', 'custom']
const [MAIN, NEW] = ['', ' new']

interface Times {
  kind: Kind
  /** `HH:MM`, as it is written. */
  time: string
  minute: string
  day: number
  custom: string
}

function timesOf(schedule: string): Times {
  const pace: Pace = describe(schedule)
  const base: Times = { kind: 'custom', time: '09:00', minute: '0', day: 1, custom: schedule }
  if (pace.kind === 'custom' || pace.kind === 'invalid') return base
  if (pace.kind === 'hourly') return { ...base, kind: 'hourly', minute: String(pace.minute) }
  return { ...base, kind: pace.kind, time: `${two(pace.hour)}:${two(pace.minute)}`, day: pace.kind === 'weekly' ? pace.day : base.day }
}

/** The schedule these times make; the key of what is wrong with them. */
function scheduleOf({ kind, time, minute, day, custom }: Times): { schedule: string } | { wrong: string } {
  if (kind === 'custom') return custom.trim() ? { schedule: custom.trim() } : { wrong: 'automations.err_custom' }
  if (kind === 'hourly') return /^\s*[0-5]?\d\s*$/.test(minute) ? { schedule: buildRrule('hourly', 0, Number(minute), 0) } : { wrong: 'automations.err_minute' }
  const at = parseTime(time)
  return at ? { schedule: buildRrule(kind, at[0], at[1], day) } : { wrong: 'automations.err_time' }
}

/** Writes an automation: what, when (with the next times in words), who and where. What is rarely needed is folded away. */
export function Editor({ id, draft: saved, onClose, onSaved }: Editing & { onClose: () => void; onSaved: (id: string) => void }) {
  const [draft, setDraft] = useState(saved)
  const [times, setTimes] = useState(() => timesOf(saved.schedule))
  const [tried, setTried] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (change: Partial<AutomationDraft>): void => setDraft((before) => ({ ...before, ...change }))
  const when = scheduleOf(times)
  const schedule = 'schedule' in when ? when.schedule : null
  const preview = usePreview(schedule, draft.timezone)
  const wrong = {
    name: !draft.name.trim() && 'automations.err_name', prompt: !draft.prompt.trim() && 'automations.err_prompt',
    when: 'wrong' in when ? when.wrong : preview?.error === 'schedule' && 'automations.err_schedule', zone: preview?.error === 'timezone' && 'automations.err_zone'
  }
  const save = async (run: boolean): Promise<void> => {
    setTried(true)
    if (Object.values(wrong).some(Boolean) || schedule === null) return
    setBusy(true)
    setError(null)
    try {
      const made = await api.automations.save(id, { ...draft, schedule, precheck: draft.precheck?.command.trim() ? draft.precheck : null })
      onSaved(made)
      onClose()
      if (run) await runNow({ ...draft, id: made })
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(false)
    }
  }
  const told = (key: string | false | undefined): string | null => (tried && key ? t(key) : null)
  return (
    <Dialog
      keep title={t(id ? 'automations.edit_title' : 'automations.new')} width={640} onClose={onClose}
      footer={<>
        <span className="start"><Button kind="ghost" icon="play" disabled={busy} tip={t('automations.save_and_run_hint')} onClick={() => save(true)}>{t('automations.save_and_run')}</Button></span>
        <Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        <Button kind="primary" disabled={busy} onClick={() => save(false)}>{t(id ? 'automations.save' : 'automations.create')}</Button>
      </>}
    >
      <div className={styles.form}>
        <Labelled label={t('automations.name')} error={told(wrong.name)}><Field autoFocus={!draft.name} value={draft.name} onChange={(name) => set({ name })} placeholder={t('automations.name_placeholder')} spellCheck /></Labelled>
        <Labelled label={t('automations.prompt')} error={told(wrong.prompt)}><TextArea rows={4} maxRows={10} value={draft.prompt} onChange={(prompt) => set({ prompt })} placeholder={t('automations.prompt_placeholder')} spellCheck /></Labelled>
        <When times={times} onChange={(change) => setTimes((before) => ({ ...before, ...change }))} error={'wrong' in when && !tried ? null : wrong.when ? t(wrong.when) : null} preview={preview} />
        <WhoAndWhere draft={draft} set={set} />
        <More draft={draft} set={set} zoneError={wrong.zone ? t(wrong.zone) : null} />
        {error && <p role="alert" className={styles.error}>{error}</p>}
      </div>
    </Dialog>
  )
}

/** What the main process makes of a schedule. */
function usePreview(schedule: string | null, timezone: string): SchedulePreview | null {
  const [preview, setPreview] = useState<SchedulePreview | null>(null)
  useEffect(() => {
    if (schedule === null) return setPreview(null)
    let current = true
    void api.automations.preview(schedule, timezone).then((next) => current && setPreview(next))
    return () => void (current = false)
  }, [schedule, timezone])
  return preview
}

function When({ times: { kind, time, minute, day, custom }, onChange, error, preview }: { times: Times; onChange: (change: Partial<Times>) => void; error: string | null; preview: SchedulePreview | null }) {
  return (
    <div className={styles.field}>
      <span>{t('automations.schedule')}</span>
      <div className={styles.when_}>
        <Segments label={t('automations.schedule')} value={kind} onChange={(next) => onChange({ kind: next })} items={KINDS.map((value) => ({ value, label: t(`automations.preset.${value}`) }))} />
        {kind === 'weekly' && <Select name={t('automations.day')} value={String(day)} onChange={(next) => onChange({ day: Number(next) })} options={[1, 2, 3, 4, 5, 6, 0].map((n) => ({ value: String(n), label: t(`automations.day.${DAYS[n]}`) }))} />}
        {kind === 'hourly' && <Field className={styles.short} value={minute} onChange={(next) => onChange({ minute: next })} aria-label={t('automations.minute')} inputMode="numeric" end={<span className="dim">{t('automations.minute_unit')}</span>} />}
        {(kind === 'daily' || kind === 'weekdays' || kind === 'weekly') && <Field className={styles.short} value={time} onChange={(next) => onChange({ time: next })} aria-label={t('automations.time')} placeholder="09:00" />}
      </div>
      {kind === 'custom' && <Field value={custom} onChange={(next) => onChange({ custom: next })} aria-label={t('automations.custom')} placeholder="0 9 * * 1-5" />}
      {error ? <small role="alert" className={styles.error}>{error}</small> : <small data-testid="next-times">{preview?.next.length ? t('automations.next_times', { times: preview.next.map((at) => near(at * 1000)).join(' · ') }) : kind === 'custom' ? t('automations.custom_hint') : preview ? t('automations.never_again') : ' '}</small>}
    </div>
  )
}

interface PartProps {
  draft: AutomationDraft
  set: (change: Partial<AutomationDraft>) => void
}

function WhoAndWhere({ draft, set }: PartProps) {
  const agents = useAgents()
  const agent = agentOf(agents, draft.agent)
  const open = useWorkspaces()?.open ?? []
  const [folders, setFolders] = useState<{ path: string; branch: string | null; shown: string }[]>([])
  useEffect(() => {
    let current = true
    void api.automations.folders(draft.workspace).then((next) => current && setFolders(next), () => {})
    return () => void (current = false)
  }, [draft.workspace])
  const known = open.some(({ root }) => root === draft.workspace)
  const several = open.length > 1 || !known
  const places = [
    { value: MAIN, label: t('automations.target_main') }, ...(open.find(({ root }) => root === draft.workspace)?.git ? [{ value: NEW, label: t('automations.target_new'), disabled: draft.reuse_session }] : []),
    ...folders.map(({ path, branch, shown }) => ({ value: path, label: branch ?? shown, hint: shown }))
  ]
  return (
    <div className={styles.pairs} data-three={!several || undefined}>
      <Pick label={t('automations.agent')}>
        <Select name={t('automations.agent')} value={draft.agent} onChange={(next) => set({ agent: next, model: '', extra_args: '' })} options={(agents ? offered(agents, draft.agent) : []).map(({ id, name }) => ({ value: id, label: name, lead: <AgentGlyph agent={id} name={name} size={16} /> }))} />
      </Pick>
      <Pick label={t('automations.model')}>{agent && <ModelPick agent={agent} value={draft.model || 'default'} onChange={(model) => set({ model: model === 'default' ? '' : model })} />}</Pick>
      {several && (
        <Pick label={t('automations.workspace')}>
          <Select name={t('automations.workspace')} value={draft.workspace} onChange={(workspace) => set({ workspace, target: null })} options={[...open.map(({ root, name }) => ({ value: root, label: name })), ...(known ? [] : [{ value: draft.workspace, label: draft.workspace.split(/[\\/]/).at(-1)! }])]} />
        </Pick>
      )}
      <Pick label={t('automations.runs_in')}>
        <Select name={t('automations.runs_in')} value={draft.workspace_mode === 'new_per_run' ? NEW : (draft.target ?? MAIN)} options={places} onChange={(place) => set({ workspace_mode: place === NEW ? 'new_per_run' : 'existing', target: place === NEW || place === MAIN ? null : place })} />
      </Pick>
    </div>
  )
}

const Pick = ({ label, children }: { label: string; children: ReactNode }) => <div className={styles.field}><span>{label}</span>{children}</div>

/** From one minute to a week. Empty while another number is written; left empty it is what it was. */
function Minutes({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value))
  const write = (next: string): void => {
    const digits = next.replace(/\D/g, '')
    setText(digits)
    if (digits) onChange(Math.max(1, Math.min(10_080, Number(digits))))
  }
  return <Field value={text} inputMode="numeric" onChange={write} onBlur={() => setText(String(value))} />
}

/** Open from the start when something in it is set. */
function More({ draft, set, zoneError }: PartProps & { zoneError: string | null }) {
  const [open, setOpen] = useState(Boolean(draft.timezone || draft.precheck || draft.reuse_session || draft.extra_args))
  const { precheck } = draft
  return (
    <div className={styles.more} data-open={open || undefined}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name={open ? 'chevron-down' : 'chevron-right'} size={13} />{t('automations.more')}</button>
      <Fold open={open} className={styles.inside}>
        <div className={styles.toggle}><span>{t('automations.reuse_session')}<small>{t('automations.reuse_hint')}</small></span><Switch on={draft.reuse_session} name={t('automations.reuse_session')} disabled={draft.workspace_mode === 'new_per_run'} onChange={(reuse_session) => set({ reuse_session, ...(reuse_session && { extra_args: '' }) })} /></div>
        <Labelled label={t('automations.precheck')} hint={t('automations.precheck_hint')}>
          <Field value={precheck?.command ?? ''} onChange={(command) => set({ precheck: { command, timeout_secs: precheck?.timeout_secs ?? 60 } })} placeholder="gh pr list --json number -q '.[0].number' | grep ." />
        </Labelled>
        <div className={styles.pairs}>
          <Labelled label={t('automations.timezone')} error={zoneError}><Field value={draft.timezone} onChange={(timezone) => set({ timezone })} placeholder={Intl.DateTimeFormat().resolvedOptions().timeZone} /></Labelled>
          <Labelled label={t('automations.grace_minutes')} hint={t('automations.grace_hint')}><Minutes value={draft.missed_run_grace_minutes} onChange={(missed_run_grace_minutes) => set({ missed_run_grace_minutes })} /></Labelled>
        </div>
        {!draft.reuse_session && <Labelled label={t('automations.extra_args')} hint={t('automations.extra_args_hint')}><Field value={draft.extra_args} onChange={(extra_args) => set({ extra_args })} placeholder="--effort high" /></Labelled>}
      </Fold>
    </div>
  )
}
