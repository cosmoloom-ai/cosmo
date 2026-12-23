import { useState } from 'react'
import type { QuitHow, QuitQuestion as Question } from '../../../shared/quitting'
import { Button } from '../../kit/button'
import { CheckBox } from '../../kit/choice'
import { Dialog } from '../../kit/dialog'
import { useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { setPrefs } from '../../lib/prefs'

/** Asks before Cosmo ends while something runs: whether it goes on without Cosmo, or stops. */
export function QuitQuestion() {
  const question = useLive(live.app.quitting, 'all')
  useCommand('app.quitCompletely', () => void api.app.quitCompletely())
  return question ? <Asking question={question} /> : null
}

const what = ({ agents, terminals }: Question, key: string): string => t(`${key}_${agents && terminals ? 'both' : agents ? 'agents' : 'terms'}`, { agents, terminals })

function Asking({ question }: { question: Question }) {
  const { goOn, completely } = question
  const [never, setNever] = useState(false)
  const answer = (how: QuitHow | null): void => {
    if (never && how) void setPrefs({ ask_to_quit: false })
    void api.app.answerQuit(how)
  }
  const stay = (): void => answer(null)
  const [title, text] = completely ? ['quit.completely_title', t('quit.completely_body')] : ['quit.title', what(question, goOn ? 'quit.go_on' : 'quit.body')]
  return (
    <Dialog question keep width={460} title={t(title)} onClose={stay} footer={
      <>
        <Button kind="ghost" onClick={stay}>{t('common.cancel')}</Button>
        {goOn && !completely && <Button onClick={() => answer('stop')}>{t('quit.stop_them')}</Button>}
        {goOn && !completely
          ? <Button kind="primary" autoFocus onClick={() => answer('leave')}>{t('quit.leave')}</Button>
          : <Button kind="danger" autoFocus onClick={() => answer(completely ? 'completely' : 'stop')}>{t(completely ? 'quit.completely_action' : 'quit.action')}</Button>}
      </>
    }>
      <div className="col gap12">
        <p>{text}</p>
        {!completely && <CheckBox on={never} onChange={setNever}>{t('quit.never_ask')}</CheckBox>}
      </div>
    </Dialog>
  )
}
