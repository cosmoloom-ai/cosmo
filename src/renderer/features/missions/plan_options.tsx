import { type ReactNode, useState } from 'react'
import type { MissionKey, MissionPatch, MissionView, Review } from '../../../shared/missions'
import { IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { type Option, Select } from '../../kit/menu'
import { Busy } from '../../kit/status'
import { Note } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { compact } from '../../lib/format'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { AgentPicker } from '../agents/picker'
import styles from './missions.module.css'
import { problemText } from './words'

const REVIEWS: readonly Review[] = ['user', 'large', 'agent', 'none']
const PARALLEL: readonly number[] = [1, 2, 3, 4, 6, 8]
const LIMITS: readonly number[] = [500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000]

/** How the whole plan is carried out: by whom, who looks at the results, how many at once, and where it stops. */
export function PlanOptions({ mission }: { mission: MissionView }) {
  const { seat, review, reviewer, limits } = mission
  const change = (patch: MissionPatch): void => void attempt(() => api.missions.change({ root: mission.root, id: mission.id }, patch))
  const agents = (n: number): Option<string> => ({ value: String(n), label: n === 1 ? t('missions.agents_one') : t('missions.agents', { n }) })
  const parallel = PARALLEL.includes(limits.parallel) ? PARALLEL : [...PARALLEL, limits.parallel].sort((a, b) => a - b)
  const tokens = limits.tokens === null || LIMITS.includes(limits.tokens) ? LIMITS : [...LIMITS, limits.tokens].sort((a, b) => a - b)
  return (
    <div className={styles.options}>
      <Option name={t('missions.who')}><AgentPicker value={seat} onChange={(who) => change({ who })} /></Option>
      <Option name={t('missions.review')}>
        <Select<Review> name={t('missions.review')} value={review} onChange={(next) => change({ review: next })} options={REVIEWS.map((value) => ({ value, label: t(`missions.review.${value}`), hint: t(`missions.review.${value}_hint`) }))} />
      </Option>
      {(review === 'agent' || review === 'large') && reviewer && <Option name={t('missions.who_step')}><AgentPicker value={reviewer} onChange={(next) => change({ reviewer: next })} /></Option>}
      <Option name={t('missions.parallel')}><Select name={t('missions.parallel')} value={String(limits.parallel)} onChange={(n) => change({ parallel: Number(n) })} options={parallel.map(agents)} /></Option>
      <Option name={t('missions.limit')}>
        <Select name={t('missions.limit')} value={String(limits.tokens ?? '')} onChange={(n) => change({ tokens: n ? Number(n) : null })} options={[{ value: '', label: t('missions.no_limit') }, ...tokens.map((n) => ({ value: String(n), label: compact(n) }))]} />
      </Option>
    </div>
  )
}

const Option = ({ name, children }: { name: string; children: ReactNode }) => <div className={styles.option}><span>{name}</span>{children}</div>

/** What is wrong with the plan. A step without checks says so itself. */
export function Problems({ mission: { problems, steps } }: { mission: MissionView }) {
  const shown = problems.filter(({ kind }) => kind !== 'no_checks' && !(kind === 'no_steps' && steps.length === 0))
  return shown.map((problem, i) => <Note key={i} tone={problem.blocks ? 'err' : 'neutral'}>{problemText(problem, steps)}</Note>)
}

/** Tells the one who wrote the plan what should be different: it knows the project by now. */
export function Adjust({ mission: { root }, planner, planning }: { mission: MissionKey; planner: string; planning: boolean }) {
  const [text, setText] = useState('')
  const send = (): void => {
    if (!text.trim()) return
    void attempt(async () => {
      await api.sessions.send({ root, id: planner }, text.trim(), false)
      setText('')
    })
  }
  if (planning) return <div className={styles.adjust}><Busy>{t('missions.now.planning')}</Busy></div>
  return (
    <div className={styles.adjust}>
      <Field value={text} onChange={setText} onEnter={send} placeholder={t('missions.adjust')} aria-label={t('missions.adjust')} end={text.trim() && <IconButton icon="arrow-up" size={24} tip={t('missions.adjust_send')} onClick={send} />} />
    </div>
  )
}
