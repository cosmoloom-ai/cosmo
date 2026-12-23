import type { ReactNode } from 'react'
import { PageHead } from '../../../app/page_head'
import { Button, IconButton } from '../../../kit/button'
import { Icon } from '../../../kit/icon'
import { WorkingDots } from '../../../kit/status'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { agentOf, useAgents } from '../../agents/agents'
import shared from '../plan.module.css'
import { jobText, partName, reviewText } from './names'
import { showOverview } from './overview'
import styles from './overview.module.css'
import type { Stop } from './way'

/** The page of one part: over it what an agent did or does, at its foot the way on. Escape goes back. */
export function PartPage({ root, stop, controls, foot, children }: { root: string; stop: Stop; controls?: ReactNode; foot?: ReactNode; children: ReactNode }) {
  return (
    <>
      <PageHead title={partName(stop.part)} controls={controls}><IconButton className={shared.back} icon="arrow-left" tip={t('plan.back')} style={{ order: -1 }} onClick={showOverview} /></PageHead>
      <div className={shared.scroll} data-part-page={stop.part} onKeyDown={(event) => event.key === 'Escape' && !event.defaultPrevented && showOverview()}>
        <div className={shared.column}>
          <AgentBar root={root} stop={stop} />
          {children}
          {foot && <footer className={shared.foot}>{foot}</footer>}
        </div>
      </div>
    </>
  )
}

/** What an agent does with this part now, or did: the user approves it, or takes it back. */
function AgentBar({ root, stop: { job, review } }: { root: string; stop: Stop }) {
  const agent = agentOf(useAgents(), job?.agent ?? review?.agent ?? '')?.name ?? ''
  if (job) {
    const drop = (): void => void attempt(() => api.plan.dropJob(root, job.id))
    const failed = job.state === 'failed'
    return (
      <div className={styles.review} data-tone={failed ? 'err' : 'run'} role={failed ? 'alert' : 'status'}>
        {failed ? <Icon name="circle-x" color="var(--err)" /> : <WorkingDots />}
        <span className="selectable">{failed ? job.error : jobText(job, agent)}</span>
        <Button small kind="ghost" onClick={drop}>{t(failed ? 'plan.dismiss' : 'plan.stop')}</Button>
      </div>
    )
  }
  if (!review) return null
  return (
    <>
      <div className={styles.review}>
        <Icon name="eye" color="var(--wait)" />
        <span><b>{t('plan.wrote', { agent })}</b>{reviewText(review)}</span>
        <Button small kind="ghost" tip={t(review.touched ? 'plan.take_back_touched' : 'plan.take_back_hint')} onClick={() => void attempt(() => api.plan.takeBack(root, review.id))}>{t('plan.take_back')}</Button>
        <Button small kind="answer" onClick={() => void attempt(() => api.plan.approve(root, review.id))}>{t('plan.approve')}</Button>
      </div>
      {review.warnings.length > 0 && <ul className={styles.warnings}>{review.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
    </>
  )
}
