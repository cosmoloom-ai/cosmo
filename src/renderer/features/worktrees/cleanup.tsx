import { useCallback, useEffect, useState } from 'react'
import type { ProjectPolicy, Rules, Run } from '../../../core/cleanup'
import { KeepCause, Reason } from '../../../core/cleanup/decide'
import { MAX_DAYS, MIN_DAYS } from '../../../core/cleanup/rules'
import type { CleanupRow, CleanupState } from '../../../shared/worktrees'
import { Button } from '../../kit/button'
import { Segments, Switch } from '../../kit/choice'
import { Confirm } from '../../kit/dialog'
import { Icon } from '../../kit/icon'
import { Setting, SettingGroup, Stepper } from '../../kit/setting'
import { Busy } from '../../kit/status'
import { Cut, Muted } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { bytes, moment } from '../../lib/format'
import { counted, t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './worktrees.module.css'

const RULES = ['merged', 'unchanged', 'inactive'] as const
type RuleName = (typeof RULES)[number]

/** Rules that take away worktrees nobody needs. What they would remove is seen before one is on. */
export function Cleanup({ root }: { root: string }) {
  const [state, setState] = useState<CleanupState | null>(null)
  const [rows, setRows] = useState<CleanupRow[] | null>(null)
  const [asking, setAsking] = useState<{ rules: Rules; rows: CleanupRow[] } | null>(null)
  const [running, setRunning] = useState(false)
  const read = useCallback(async (): Promise<void> => {
    const next = await api.worktrees.cleanup(root)
    setState(next)
    setRows(null)
    setRows(await api.worktrees.previewCleanup(root, null))
  }, [root])
  useEffect(() => void attempt(read), [read])
  if (!state) return null
  const { rules, project, runs } = state

  const save = async (next: Rules): Promise<void> => {
    setState({ ...state, rules: next })
    await api.worktrees.setRules(next)
    await read()
  }
  /** Stricter rules are saved at once. Those that would remove something now ask first. */
  const change = (next: Rules): Promise<void | undefined> => attempt(async () => {
    const found = await api.worktrees.previewCleanup(root, next)
    const known = new Set(rows?.filter(({ goes }) => goes).map(({ path }) => path))
    const more = found.filter(({ goes, path }) => goes && !known.has(path))
    if (more.length > 0 && project.use === 'global') setAsking({ rules: next, rows: more })
    else await save(next)
  })
  const here = (use: ProjectPolicy['use']): Promise<void | undefined> => attempt(async () => {
    // Rules of its own come from the project's file; they are not made here.
    if (use !== 'custom') await api.worktrees.setProjectRules(root, { use })
    await read()
  })
  const run = async (): Promise<void> => {
    setRunning(true)
    try {
      const report = await api.worktrees.cleanNow(root)
      toast({ title: counted('cleanup.run_done', report.removed, { size: bytes(report.freed) }), tone: report.failed > 0 ? 'err' : 'ok' })
      await read()
    } finally {
      setRunning(false)
    }
  }
  const going = rows?.filter(({ goes }) => goes) ?? []
  const days = (rule: 'unchanged' | 'inactive') => (
    <Stepper name={t('worktrees.days_of', { rule: t(`cleanup.rule_${rule}`) })} value={rules[rule].after_days} min={MIN_DAYS} max={MAX_DAYS} show={(n) => counted('cleanup.days', n)} onChange={(after_days) => change({ ...rules, [rule]: { ...rules[rule], after_days } })} />
  )
  const turn = (rule: RuleName, enabled: boolean): Promise<void | undefined> => change({ ...rules, [rule]: { ...rules[rule], enabled } })
  return (
    <div className={styles.cleanup}>
      <SettingGroup title={t('cleanup.rules')} hint={t('worktrees.rules_hint')} action={<Segments label={t('worktrees.in_this_project')} value={project.use} onChange={here} items={[{ value: 'global', label: t('worktrees.rules_apply') }, ...(project.use === 'custom' ? [{ value: 'custom' as const, label: t('worktrees.rules_own') }] : []), { value: 'off', label: t('worktrees.rules_not_here') }]} />}>
        {RULES.map((rule) => (
          <Setting key={rule} label={t(`cleanup.rule_${rule}`)} hint={t(`cleanup.rule_${rule}_hint`)}>
            {rule !== 'merged' && rules[rule].enabled && days(rule)}
            <Switch on={rules[rule].enabled} name={t(`cleanup.rule_${rule}`)} onChange={(on) => void turn(rule, on)} />
          </Setting>
        ))}
        <Setting label={t('cleanup.keep_when')} hint={t('cleanup.keep_when_hint')}>
          <Segments label={t('cleanup.keep_when')} value={rules.keep_when} onChange={(keep_when) => change({ ...rules, keep_when })} items={[{ value: 'any_local_files', label: t('cleanup.keep_any_local') }, { value: 'uncommitted', label: t('cleanup.keep_when_uncommitted') }]} />
        </Setting>
      </SettingGroup>
      <SettingGroup title={t('worktrees.now')} hint={rows && (going.length > 0 ? t('cleanup.preview_summary', { n: going.length, total: rows.length }) : t('worktrees.none_go'))} action={going.length > 0 && <RunNow n={going.length} busy={running} onRun={run} />}>
        {rows === null ? <div className={styles.waiting}><Busy>{t('cleanup.previewing')}</Busy></div> : rows.length === 0 ? <div className={styles.waiting}><Muted>{t('worktrees.none')}</Muted></div> : <Preview rows={rows} />}
      </SettingGroup>
      {runs.length > 0 && <SettingGroup title={t('cleanup.activity')}>{runs.slice(0, 10).map((one) => <Past key={one.id} run={one} />)}</SettingGroup>}
      {asking && (
        <Confirm title={t('cleanup.enable_title')} text={counted('cleanup.enable_body', asking.rows.length)} action={t('cleanup.enable_action')} danger onConfirm={() => save(asking.rules)} onClose={() => setAsking(null)}>
          <div className={styles.previewBox}><Preview rows={asking.rows} /></div>
        </Confirm>
      )}
    </div>
  )
}

function RunNow({ n, busy, onRun }: { n: number; busy: boolean; onRun: () => Promise<void> }) {
  const [asking, setAsking] = useState(false)
  return (
    <>
      <Button small icon="eraser" disabled={busy} onClick={() => setAsking(true)}>{t(busy ? 'cleanup.running' : 'cleanup.run_now')}</Button>
      {asking && <Confirm title={t('cleanup.run_title')} text={counted('cleanup.run_body', n)} action={t('worktrees.delete_n', { n })} danger onConfirm={onRun} onClose={() => setAsking(false)} />}
    </>
  )
}

/** What goes comes first; of the others, why they stay. */
const Preview = ({ rows }: { rows: readonly CleanupRow[] }) => rows.toSorted((a, b) => Number(b.goes) - Number(a.goes)).map(({ path, name, size, goes, reason, cause, waiting }) => (
  <div key={path} className={styles.preview} data-goes={goes || undefined}>
    <Icon name={goes ? 'trash' : 'folder-git-2'} size={14} />
    <Cut>{name}</Cut>
    <span>{goes && reason ? t(Reason.key(reason)) : waiting ? t('cleanup.keep_waiting_days', { n: waiting.elapsed_days, of: waiting.after_days }) : cause && t(KeepCause.key(cause))}</span>
    <small>{size === null ? '' : bytes(size)}</small>
  </div>
))

function Past({ run: { started, trigger, removed, kept, failed, freed, rows } }: { run: Run }) {
  const told = rows.filter(({ outcome }) => outcome !== 'kept')
  return (
    <Setting
      label={t('worktrees.run_said', { counts: t('cleanup.run_counts', { removed, kept, failed }), size: bytes(freed) })} hint={`${moment(started)} · ${t(`cleanup.trigger_${trigger}`)}`}
      below={told.length > 0 && <ul className={styles.told}>{told.map(({ path, name, branch_kept, error }) => <li key={path}><b>{name}</b>{error ? ` ${error}` : branch_kept ? ` · ${t('cleanup.branch_kept', { branch: branch_kept })}` : ''}</li>)}</ul>}
    />
  )
}
