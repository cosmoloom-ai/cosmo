import { useState } from 'react'
import type { PlanAsk, PlanState } from '../../../../shared/plan'
import { Button } from '../../../kit/button'
import { TextArea } from '../../../kit/field'
import { attempt } from '../../../kit/toasts'
import { MAC } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { usePlanAgent, WhoPicker } from '../who'
import { AnalyseDialog } from './analyse_dialog'
import styles from './overview.module.css'

/** An idea that was typed but not sent yet stays, whatever page the user goes to and also when the window closes. */
const place = (root: string): string => `cosmo.idea ${root}`

/** A project without a plan: the user says what they want, or an agent reads the code that is there. */
export function Start({ root, state }: { root: string; state: PlanState }) {
  const [idea, setIdea] = useState(() => localStorage.getItem(place(root)) ?? '')
  const [analysing, setAnalysing] = useState(false)
  const [busy, setBusy] = useState(false)
  const { who } = usePlanAgent()
  const write = (next: string): void => {
    setIdea(next)
    if (next) localStorage.setItem(place(root), next)
    else localStorage.removeItem(place(root))
  }
  const go = async (does: PlanAsk): Promise<void> => {
    if (!idea.trim() || busy) return
    setBusy(true)
    await attempt(async () => {
      const kept = await api.plan.saveIntent(root, idea.trim(), state.intent)
      if (kept) throw new Error(t('plan.changed_meanwhile'))
      localStorage.removeItem(place(root))
      await api.plan.ask(root, does, who)
    })
    setBusy(false)
  }
  return (
    <div className={styles.start}>
      <h1>{t('plan.start_title')}</h1>
      <div className={styles.idea}>
        <TextArea
          bare autoFocus rows={5} maxRows={16} value={idea} onChange={write} placeholder={t('plan.start_placeholder')} aria-label={t('plan.start_title')}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
            event.preventDefault()
            void go({ do: 'requirements' })
          }}
        />
        <footer>
          <WhoPicker />
          <span className="grow" />
          <Button kind="ghost" disabled={!idea.trim() || busy} tip={t('plan.ask_questions_hint')} onClick={() => void go({ do: 'questions' })}>{t('plan.ask_questions')}</Button>
          <Button kind="primary" disabled={!idea.trim() || busy} onClick={() => void go({ do: 'requirements' })}>{t('plan.derive')}<kbd>{MAC ? '⌘↵' : 'Ctrl+↵'}</kbd></Button>
        </footer>
      </div>
      {state.code && (
        <div className={styles.code}>
          <span><b>{t('plan.has_code')}</b>{t('plan.has_code_hint')}</span>
          {state.offer && <Button kind="ghost" onClick={() => void attempt(() => api.plan.declineAnalysis(root))}>{t('plan.not_now')}</Button>}
          <Button onClick={() => setAnalysing(true)}>{t('plan.analyse_open')}</Button>
        </div>
      )}
      <p className={styles.then}>{t('plan.start_then')}</p>
      {analysing && <AnalyseDialog root={root} state={state} onClose={() => setAnalysing(false)} />}
    </div>
  )
}
