import { useState } from 'react'
import type { PlanState, StepScope } from '../../../../shared/plan'
import { Button } from '../../../kit/button'
import { CheckBox } from '../../../kit/choice'
import { Dialog } from '../../../kit/dialog'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { usePlanAgent, WhoPicker } from '../who'
import { counted, partName } from './names'
import { Options } from './options'

/** What an agent makes from the code that is there: the intent and the requirements always, and the diagrams and screens that are ticked. */
export function AnalyseDialog({ root, state, onClose }: { root: string; state: PlanState; onClose: () => void }) {
  const drawn = state.steps.find(({ id }) => id === 'architecture')!.scopes
  const ui = state.steps.find(({ id }) => id === 'ui_design')!.scopes[0]!
  const [draw, setDraw] = useState(true)
  const [design, setDesign] = useState(false)
  const [picks, setPicks] = useState<Record<string, string[]>>(() => Object.fromEntries(drawn.map((scope) => [scope.project ?? '', picked(scope)])))
  const [screens, setScreens] = useState(() => picked(ui))
  const { who } = usePlanAgent()
  const chosen = draw ? drawn.map(({ project }) => ({ project, picks: picks[project ?? ''] ?? [] })) : []
  const count = chosen.reduce((sum, scope) => sum + scope.picks.length, 0) + (design ? screens.length : 0)
  const go = (): void => {
    onClose()
    void attempt(() => api.plan.ask(root, { do: 'analyse', diagrams: chosen, ui: design ? screens : [] }, who))
  }
  return (
    <Dialog
      title={t('plan.analyse_title')} width={600} onClose={onClose}
      footer={<><WhoPicker /><span className="grow" /><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" autoFocus onClick={go}>{t('plan.an_go')}</Button></>}
    >
      <div className="col gap16">
        <p className="dim">{t('plan.analyse_what')}</p>
        <CheckBox on={draw} onChange={setDraw}>{partName('architecture')}</CheckBox>
        {draw && drawn.map((scope) => <Options key={scope.project ?? ''} scope={scope} picks={picks[scope.project ?? ''] ?? []} title={drawn.length > 1} onChange={(next) => setPicks((all) => ({ ...all, [scope.project ?? '']: next }))} />)}
        {state.ui && <CheckBox on={design} onChange={setDesign}>{t('plan.an_ui')}</CheckBox>}
        {design && <Options scope={ui} picks={screens} onChange={setScreens} />}
        <p className="dim">{count ? counted('plan.analyse_makes', count) : t('plan.an_only_text')}</p>
      </div>
    </Dialog>
  )
}

const picked = ({ options }: StepScope): string[] => options.filter((option) => option.picked).map(({ id }) => id)
