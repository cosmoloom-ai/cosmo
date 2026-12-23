import { useState } from 'react'
import { specOf } from '../../../core/providers/catalog'
import type { AutomationInfo, AutomationRun } from '../../../shared/automations'
import { Button, IconButton } from '../../kit/button'
import { Switch } from '../../kit/choice'
import { Confirm } from '../../kit/dialog'
import { Icon } from '../../kit/icon'
import { Markdown } from '../../kit/markdown'
import { Menu, MenuItem } from '../../kit/menu'
import { StatusDot } from '../../kit/status'
import { attempt, toast } from '../../kit/toasts'
import { near } from '../../lib/days'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { openWork } from '../work/work'
import { useWorkspaces } from '../workspaces/workspaces'
import styles from './automations.module.css'
import { paceText, RUN_STATUS, runSays, tookText } from './words'

/** Starts one now, and says where it went. */
export const runNow = ({ id, workspace, name }: Pick<AutomationInfo, 'id' | 'workspace' | 'name'>, rerunOf?: string): Promise<void | undefined> => attempt(async () => {
  const session = await api.automations.runNow(id, rerunOf)
  toast({ id: `run ${id}`, title: t('automations.toast_started', { name }), tone: 'ok', actions: session ? [{ label: t('automations.open_session'), run: () => openWork({ root: workspace, id: session }) }] : undefined })
})

/** One automation: what it does, when it runs next, and what came of it. */
export function One({ automation, onBack, onEdit }: { automation: AutomationInfo; onBack: () => void; onEdit: () => void }) {
  const { id, name, prompt, agent, model, workspace, workspace_mode, target, pace, timezone, enabled, next, open, precheck, reuse_session } = automation
  const [deleting, setDeleting] = useState(false)
  const project = useWorkspaces()?.open.find(({ root }) => root === workspace)?.name ?? workspace
  const runs = useLive(live.automations.runs, id)
  const where = workspace_mode === 'new_per_run' ? t('automations.target_new') : (target ?? t('automations.target_main'))
  const facts = [
    [t('automations.agent'), [specOf(agent).name, model].filter(Boolean).join(' · ')], [t('automations.workspace'), project], [t('automations.runs_in'), where],
    ...(reuse_session ? [[t('automations.session'), t('automations.session_reuse')]] : []), ...(precheck ? [[t('automations.precheck'), precheck.command]] : [])
  ] as [string, string][]
  return (
    <>
      <button type="button" className={styles.back} onClick={onBack}><Icon name="chevron-left" size={13} />{t('hub.automations')}</button>
      <header className={styles.head}>
        <h1>{name}</h1>
        <Switch on={enabled} name={t('automations.enabled')} onChange={(on) => attempt(() => api.automations.setEnabled(id, on))} />
        <Button small onClick={onEdit}>{t('automations.edit')}</Button>
        <Button small kind="primary" icon="play" disabled={!open} tip={open ? undefined : t('automations.err_not_open')} onClick={() => runNow(automation)}>{t('automations.run_now')}</Button>
        <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('work.actions')} />}><MenuItem icon="trash" danger onClick={() => setDeleting(true)}>{t('automations.delete_it')}</MenuItem></Menu>
      </header>
      <p className={styles.hint}>
        {[paceText(pace), timezone].filter(Boolean).join(' · ')}
        {' · '}{!enabled ? t('automations.paused') : !open ? t('automations.closed_hint') : next === null ? t('automations.never_again') : t('automations.next', { when: near(next * 1000) })}
      </p>
      <p className={styles.prompt}>{prompt}</p>
      <dl className={styles.facts}>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd className="cut" data-tip={value} data-tip-when="cut">{value}</dd></div>)}</dl>
      <section className={styles.runs}>
        <h2>{t('automations.runs')}</h2>
        {runs?.map((run) => <Run key={run.id} run={run} automation={automation} />)}
        {runs?.length === 0 && <p className={styles.hint}>{t('automations.no_runs')}</p>}
      </section>
      {deleting && <Confirm danger title={t('automations.delete_title', { name })} text={t('automations.delete_text')} action={t('automations.delete_it')} onConfirm={() => api.automations.remove(id)} onClose={() => setDeleting(false)} />}
    </>
  )
}

function Run({ run, automation }: { run: AutomationRun; automation: AutomationInfo }) {
  const [open, setOpen] = useState(false)
  const { status, at, took, manual, session, result, output, times } = run
  const says = runSays(run)
  const isLong = result !== null || output !== null
  const Line = isLong ? 'button' : 'div'
  const about = [t(`automations.status.${status}`), took !== null && tookText(took), manual && t('automations.trigger_manual'), times > 1 && t('automations.times', { n: times })].filter(Boolean).join(' · ')
  return (
    <div className={styles.run} data-open={open || undefined}>
      <Line className={styles.runLine} {...(isLong && { type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open) })}>
        <StatusDot status={RUN_STATUS[status]} />
        <span className={styles.runAt}>{near(at * 1000)}</span>
        <span className={styles.runText}><span className="cut">{says || about}</span>{says && <small className="cut">{about}</small>}</span>
        {isLong && <Icon name={open ? 'chevron-down' : 'chevron-right'} size={13} />}
      </Line>
      <span className={styles.runActions}>
        {status !== 'starting' && status !== 'running' && <IconButton icon="rotate-ccw" tip={t('automations.rerun')} disabled={!automation.open} onClick={() => runNow(automation, run.id)} />}
        {session && <Button small onClick={() => openWork({ root: automation.workspace, id: session })}>{t('automations.open_session')}</Button>}
      </span>
      {open && <div className={styles.result}>{result ? <Markdown text={result} /> : <pre>{output}</pre>}</div>}
    </div>
  )
}
