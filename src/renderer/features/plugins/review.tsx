import { useEffect, useState } from 'react'
import type { PlannedSkill, SkillPlan } from '../../../shared/plugins'
import { Button } from '../../kit/button'
import { CheckBox } from '../../kit/choice'
import { Dialog } from '../../kit/dialog'
import { Busy } from '../../kit/status'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './plugins.module.css'

/** What would happen in each folder agents read skills from; written only when the user says so. `root` is null for the folders of every project. */
export function ReviewPlaces({ root, onClose }: { root: string | null; onClose: () => void }) {
  const [plan, setPlan] = useState<SkillPlan | null>(null)
  const [replace, setReplace] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  useEffect(() => void attempt(() => api.plugins.plan(root)).then((made) => (made ? setPlan(made) : onClose())), [root]) // eslint-disable-line react-hooks/exhaustive-deps
  const count = (plan?.pending ?? 0) + replace.size
  const apply = async (): Promise<void> => {
    setBusy(true)
    const done = await attempt(() => api.plugins.apply(plan!.id, [...replace]))
    if (done) {
      const { kept, backed_up, changed_since } = done
      const more = [kept && t('skills.kept', { n: kept }), backed_up && t('skills.backed_up', { n: backed_up }), changed_since && t('skills.changed_since', { n: changed_since })].filter(Boolean)
      toast({ title: t('skills.applied', { written: done.written, linked: done.linked, removed: done.removed }), detail: more.join(' · ') || undefined, tone: 'ok' })
    }
    onClose()
  }
  const toggle = (place: string, on: boolean): void => setReplace((old) => new Set(on ? [...old, place] : [...old].filter((other) => other !== place)))
  return (
    <Dialog
      title={t(root ? 'skills.review_project' : 'skills.review_global')} width={640} onClose={onClose}
      footer={<><span className={`start ${styles.hint}`}>{plan && (count ? t('skills.changes_n', { n: count }) : t('skills.nothing_to_do'))}</span><Button kind="ghost" onClick={onClose}>{t(plan && !count ? 'common.close' : 'common.cancel')}</Button>{(!plan || count > 0) && <Button kind="primary" disabled={!plan || busy} onClick={apply}>{t('skills.apply')}</Button>}</>}
    >
      {!plan ? <Busy>{t('skills.planning')}</Busy> : (
        <div className={styles.preview}>
          <p className={styles.hint}>{t('skills.review_intro')}</p>
          {plan.places.map(({ folder, agents, changes, same }) => (
            <section key={folder}>
              <h4 className="mono">{folder}</h4>
              <p className={styles.hint}>{agents.length ? t('skills.read_by', { agents: agents.join(', ') }) : t('skills.no_agent_here')}</p>
              <ul className={styles.changes}>
                {changes.map((change) => <Change key={change.path} change={change} replace={replace.has(change.path)} onReplace={(on) => toggle(change.path, on)} />)}
                {same > 0 && <li><span className={styles.hint}>{t('skills.up_to_date_n', { n: same })}</span></li>}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Dialog>
  )
}

function Change({ change: { skill, action }, replace, onReplace }: { change: PlannedSkill; replace: boolean; onReplace: (on: boolean) => void }) {
  if (typeof action === 'string') return <li><span>{skill}</span><span className={styles.hint}>{t(`skills.act_${action}`)}</span></li>
  return (
    <li>
      <span>{skill}<small>{t(replace ? 'skills.replace_hint' : `skills.left_${action.left_alone}`)}</small></span>
      <CheckBox on={replace} onChange={onReplace}>{t('skills.replace')}</CheckBox>
    </li>
  )
}
