import { useMemo, useState } from 'react'
import type { ForgeKey, Job, RepositoryPlace, RunRow } from '../../../shared/forge'
import { Button, IconButton } from '../../kit/button'
import { Fold } from '../../kit/fold'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine } from '../../kit/menu'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { ago, t } from '../../lib/i18n'
import { api, live, useLiveState } from '../../lib/ipc'
import { askAgent, ListFilter, NoRows, OutcomeIcon, Waiting } from './forge_parts'
import { type Asked, ForgeProblem } from './forge_problem'
import styles from './git.module.css'
import type { ViewProps } from './git_page'
import { JobLog } from './job_log'
import { Back, Panes, Rows } from './panes'
import { itemOf, useRepositoryPlace } from './places'

/** The runs of a repository's workflows, and the picked one with its jobs and their logs. */
export function CiView({ root, item, pick }: ViewProps) {
  const here = useRepositoryPlace(root, 'runs', item)
  if (!here) return <Waiting />
  const { place, id, has } = here
  if (!has) return <Empty icon="circle-play" title={t('forge.no_ci', { service: place.name })} hint={t('forge.no_ci_hint')} />
  return <Runs key={place.cwd} root={root} place={place} item={id} pick={(next) => pick(next === null ? null : itemOf(place.repository, next))} />
}

function Runs({ root, place, item, pick }: ViewProps & { place: RepositoryPlace }) {
  const { cwd, service } = place
  const [query, setQuery] = useState('')
  const { value: rows, error } = useLiveState(live.forge.runs, { root, cwd, source: service })
  const words = query.trim().toLowerCase()
  const shown = useMemo(() => rows?.filter(({ title, workflow, branch }) => `${title} ${workflow} ${branch}`.toLowerCase().includes(words)) ?? [], [rows, words])
  if (error && !rows) return <ForgeProblem root={root} error={error} at={place} />
  if (!rows && !item) return <Waiting />
  if (rows?.length === 0 && !item) return <Empty icon="circle-play" title={t('git.no_runs')} hint={t(service === 'github' ? 'forge.no_runs_hint' : 'forge.no_pipelines_hint')} />
  return (
    <Panes picked={item !== null} onClose={() => pick(null)}>
      <div className={styles.side}>
        <ListFilter query={query} onQuery={setQuery} label={t('forge.find_run')} />
        {!rows ? <Waiting /> : shown.length === 0 ? <NoRows>{t('forge.nothing_fits')}</NoRows> : <Rows label={t('git.ci')} items={shown} keyOf={({ id }) => id} picked={item} height={50} pick={({ id }) => pick(id)}>{(run) => <Run run={run} />}</Rows>}
      </div>
      {item && <div className={styles.detail}><RunView key={item} of={{ root, cwd, id: item }} at={place} onClose={() => pick(null)} /></div>}
    </Panes>
  )
}

function Run({ run: { title, workflow, branch, state, time } }: { run: RunRow }) {
  return (
    <>
      <OutcomeIcon state={state} />
      <span className={styles.two}>
        <span className="cut" data-tip={title} data-tip-when="cut">{title}</span>
        <span className={styles.under}><span className="cut">{workflow} · {branch}</span></span>
      </span>
      {time !== null && <span className={styles.end}>{ago(time)}</span>}
    </>
  )
}

/** `42s`, `3m 5s`. */
const lasted = (seconds: number): string => (seconds < 60 ? t('forge.seconds', { n: Math.round(seconds) }) : t('forge.minutes', { m: Math.floor(seconds / 60), n: Math.round(seconds % 60) }))

function RunView({ of, at, onClose }: { of: ForgeKey; at: Asked; onClose: () => void }) {
  const { value: run, error } = useLiveState(live.forge.run, of)
  if (error && !run) return <><div className={styles.head}><Back onClick={onClose} /></div><ForgeProblem root={of.root} error={error} at={at} /></>
  if (!run) return <Waiting />
  const { title, workflow, branch, event, state, time, url, jobs, can } = run
  const canRerun = can.includes('rerun') && state !== 'running'
  return (
    <>
      <header className={styles.head}>
        <Back onClick={onClose} />
        <div style={{ minWidth: 0 }}>
          <h2>{title}</h2>
          <div className={styles.facts}><OutcomeIcon state={state} size={13} /><span>{workflow}</span><code data-tip={branch} data-tip-when="cut">{branch}</code><span>{event.replaceAll('_', ' ')}</span>{time !== null && <span>{ago(time)}</span>}</div>
        </div>
        <div className={styles.actions}>
          {state === 'failed' && can.includes('brief') && <Button kind="primary" onClick={() => void askAgent(of.root, () => api.forge.askToFix(of), { name: branch, from: `origin/${branch}` })}>{t('git.fix_with_agent')}</Button>}
          {state === 'running' && can.includes('cancel') && <Button onClick={() => void attempt(() => api.forge.cancel(of))}>{t('forge.cancel_run')}</Button>}
          <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('common.more')} />}>
            {canRerun && state === 'failed' && <MenuItem icon="rotate-cw" onClick={() => void attempt(() => api.forge.rerun(of, true))}>{t('forge.rerun_failed')}</MenuItem>}
            {canRerun && <MenuItem icon="refresh-cw" onClick={() => void attempt(() => api.forge.rerun(of, false))}>{t('forge.rerun')}</MenuItem>}
            {canRerun && <MenuLine />}
            <MenuItem icon="external-link" onClick={() => void attempt(() => api.app.openLink(url))}>{t('git.open_browser')}</MenuItem>
            <MenuItem icon="link" onClick={() => void navigator.clipboard.writeText(url)}>{t('pr.copy_link')}</MenuItem>
          </Menu>
          <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
        </div>
      </header>
      {jobs.length === 0 && state !== 'running' && <Empty icon="circle-play" title={t('forge.no_jobs')} hint={t('forge.no_jobs_hint', { service: at.name })}><Button icon="external-link" onClick={() => void attempt(() => api.app.openLink(url))}>{t('git.open_browser')}</Button></Empty>}
      <div className={styles.checks}>{jobs.map((job) => <OneJob key={job.id} of={of} job={job} />)}</div>
    </>
  )
}

/** A job with its steps; one that failed is open, with the end of its log a click away. One that stands for a run elsewhere leads there. */
function OneJob({ of, job: { id, name, state, seconds, steps, link } }: { of: ForgeKey; job: Job }) {
  const [open, setOpen] = useState(state === 'failed')
  const [log, setLog] = useState(false)
  if (link !== null) {
    return (
      <button type="button" className={styles.check} onClick={() => void attempt(() => api.app.openLink(link))}>
        <Icon name="git-fork" size={12} /><OutcomeIcon state={state} /><span className="cut">{name}</span><span className={styles.end}>{t('int.child_pipeline')}</span><Icon name="external-link" size={12} />
      </button>
    )
  }
  return (
    <section>
      <button type="button" className={styles.check} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} /><OutcomeIcon state={state} /><span className="cut">{name}</span>{seconds !== null && <span className={styles.end}>{lasted(seconds)}</span>}
      </button>
      <Fold open={open}>
        <div className={styles.steps}>
          {steps.map((step, i) => <div key={i} className={styles.check}><OutcomeIcon state={step.state} size={12} /><span className="cut">{step.name}</span></div>)}
          {state !== 'running' && <Button small kind="ghost" icon="scroll-text" aria-expanded={log} onClick={() => setLog(!log)}>{t(log ? 'forge.hide_log' : 'forge.show_log')}</Button>}
        </div>
        <Fold open={log}><JobLog of={{ ...of, id }} /></Fold>
      </Fold>
    </section>
  )
}
