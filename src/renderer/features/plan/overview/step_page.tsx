import { useState } from 'react'
import type { Output, ProjectType, Step } from '../../../../core/pipeline'
import type { StepOptionInfo, StepScope } from '../../../../shared/plan'
import { Button, IconButton } from '../../../kit/button'
import { Segments } from '../../../kit/choice'
import { Icon } from '../../../kit/icon'
import { Menu, MenuItem, Select } from '../../../kit/menu'
import { WorkingDots } from '../../../kit/status'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { confirm } from '../../../kit/confirm'
import { usePlanAgent, WhoPicker } from '../who'
import { counted, partName, stepHint } from './names'
import { Options } from './options'
import type { PartProps } from './overview'
import { showOverview } from './overview'
import { PartPage } from './part_page'

const TYPES: Record<ProjectType, string> = {
  web_app: 'ptype.web', microservices: 'ptype.microservices', mobile: 'ptype.mobile', desktop: 'ptype.desktop', api: 'ptype.api', library: 'ptype.library', cli: 'ptype.cli', data_pipeline: 'ptype.data',
  serverless: 'ptype.serverless', embedded: 'ptype.embedded', fpga: 'ptype.fpga', ml: 'ptype.ml', game: 'ptype.game'
}

/** Shows something an agent made, where it belongs. */
export function openOutput({ kind, value }: Output): void {
  if (kind === 'diagram') goTo({ place: 'plan', view: 'diagrams', item: value })
  else if (value.startsWith('screen:')) goTo({ place: 'plan', view: 'screens', item: value.slice('screen:'.length) })
  else if (/^\.cosmo\/ui(\/|$)/.test(value)) goTo({ place: 'plan', view: 'screens' })
  else if (value.startsWith('contracts/')) goTo({ place: 'plan', view: 'contracts', item: value })
  else goTo({ place: 'code', file: value })
}

/** An optional design step: what to make, what is there already, and the button that lets an agent make it. */
export function StepPage({ root, state, stop }: PartProps) {
  const id = stop.part as Step
  const step = state.steps.find((one) => one.id === id)!
  const { who } = usePlanAgent()
  const [fromCode, setFromCode] = useState(false)
  // Shown at once: the file is written behind it.
  const [mine, setMine] = useState<Record<string, string[]>>({})
  const picksOf = ({ project, options }: StepScope): string[] => mine[project ?? ''] ?? options.filter(({ picked }) => picked).map((option) => option.id)
  const { job } = stop
  const isBusy = job !== null && job.state !== 'failed'
  const pick = (scope: StepScope, picks: string[]): void => {
    setMine((all) => ({ ...all, [scope.project ?? '']: picks }))
    void attempt(() => api.plan.pick(root, id, scope.project, picks))
  }
  const run = (scope: StepScope): Promise<unknown> => attempt(() => api.plan.ask(root, { do: 'step', step: id, project: scope.project, from_code: fromCode }, who))
  const removeStep = (): void => confirm({
    title: t('plan.remove_step_title', { step: partName(id) }), text: t('plan.remove_step_body'), action: t('plan.remove_step'),
    run: async () => {
      await api.plan.setStep(root, id, false)
      showOverview()
    }
  })
  const standing = (option: StepOptionInfo) => {
    const item = job?.items.find(({ title }) => title === t(option.key))
    if (item?.state === 'working') return <WorkingDots />
    if (item?.state === 'failed') return <span data-tip={item.error ?? undefined}><Icon name="circle-x" color="var(--err)" /></span>
    return option.output && <Button small kind="ghost" onClick={() => openOutput(option.output!)}>{t('plan.open')}</Button>
  }
  const several = step.scopes.length > 1
  return (
    <PartPage root={root} stop={stop} controls={(
      <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('work.actions')} />}><MenuItem icon="x" onClick={removeStep}>{t('plan.remove_step')}</MenuItem></Menu>
    )}>
      <div className="col gap16">
        <div className="row gap12">
          <p className="grow dim">{stepHint(id)}</p>
          {state.code && <Segments value={fromCode ? 'code' : 'plan'} onChange={(next) => setFromCode(next === 'code')} items={[{ value: 'plan', label: t('plan.from_plan'), tip: t('plan.from_plan_hint') }, { value: 'code', label: t('plan.from_code'), tip: t('plan.from_code_hint') }]} />}
        </div>
        {step.scopes.map((scope) => {
          const picks = picksOf(scope)
          const made = scope.options.filter((option) => picks.includes(option.id) && option.output).length
          return (
            <section key={scope.project ?? ''} className="col gap8" data-scope={scope.project ?? ''}>
              {(several || scope.type) && (
                <div className="row gap8">
                  {several && <b>{scope.name || t('plan.scope_workspace')}</b>}
                  {scope.type && <Select bare name={t('plan.project_type')} value={scope.type} onChange={(type) => { setMine({}); void attempt(() => api.plan.setType(root, scope.project, type)) }} options={(Object.keys(TYPES) as ProjectType[]).map((value) => ({ value, label: t(TYPES[value]) }))} />}
                </div>
              )}
              <Options scope={scope} picks={picks} onChange={(next) => pick(scope, next)} end={standing} />
              {!isBusy && (
                <div className="row gap6">
                  <Button kind={several && scope.project !== null ? 'secondary' : 'primary'} disabled={!picks.length} onClick={() => void run(scope)}>{made === picks.length && made > 0 ? t('plan.make_again') : counted('plan.make_n', picks.length)}</Button>
                  <WhoPicker />
                </div>
              )}
            </section>
          )
        })}
      </div>
    </PartPage>
  )
}
