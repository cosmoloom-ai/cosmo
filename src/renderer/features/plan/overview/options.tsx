import { useState } from 'react'
import type { StepOptionInfo, StepScope } from '../../../../shared/plan'
import { CheckBox } from '../../../kit/choice'
import { t } from '../../../lib/i18n'
import styles from './options.module.css'

interface OptionsProps {
  scope: StepScope
  picks: readonly string[]
  onChange: (picks: string[]) => void
  /** Says which project it is about. */
  title?: boolean
  /** At the end of a row: what is there already. */
  end?: (option: StepOptionInfo) => React.ReactNode
}

/** What a step can make, to tick: what fits this kind of project first, the rest behind a button. */
export function Options({ scope, picks, onChange, title, end }: OptionsProps) {
  const [all, setAll] = useState(false)
  const isMain = ({ id, need, picked, output }: StepOptionInfo): boolean => need === 'recommended' || picked || output !== null || picks.includes(id)
  const main = scope.options.filter(isMain)
  const shown = all || main.length === 0 ? scope.options : main
  const toggle = (id: string): void => onChange(picks.includes(id) ? picks.filter((one) => one !== id) : scope.options.map((option) => option.id).filter((one) => one === id || picks.includes(one)))
  return (
    <section className={styles.options}>
      {title && <h3>{scope.name || t('plan.scope_workspace')}</h3>}
      {shown.map((option) => (
        <div key={option.id} className={styles.option}>
          <CheckBox on={picks.includes(option.id)} onChange={() => toggle(option.id)}><span className={styles.words}><span>{t(option.key)}</span><small className="cut" data-tip={t(`${option.key}.desc`)} data-tip-when="cut">{t(`${option.key}.desc`)}</small></span></CheckBox>
          {end?.(option)}
        </div>
      ))}
      {shown.length < scope.options.length && <button type="button" className={styles.more} onClick={() => setAll(true)}>{t('plan.an_more', { n: scope.options.length - shown.length })}</button>}
      {all && main.length > 0 && main.length < scope.options.length && <button type="button" className={styles.more} onClick={() => setAll(false)}>{t('plan.an_fewer')}</button>}
    </section>
  )
}
