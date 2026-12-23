import { useEffect, useRef, useState } from 'react'
import type { PlanState } from '../../../../shared/plan'
import { Button } from '../../../kit/button'
import { cx } from '../../../kit/cx'
import { Labelled, TextArea } from '../../../kit/field'
import { Note } from '../../../kit/text'
import { attempt } from '../../../kit/toasts'
import { useCommand } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { usePlanAgent, WhoPicker } from '../who'
import type { PartProps } from './overview'
import styles from './overview.module.css'
import { PartPage } from './part_page'

const PAUSE_MS = 600

/** The text the user writes, saved while they write. When somebody else changed the file meanwhile, both stay until the user chooses. */
function useIntent(root: string, onDisk: string) {
  const [text, setText] = useState(onDisk)
  const [theirs, setTheirs] = useState<string | null>(null)
  /** What the file held when it was last read or saved. */
  const had = useRef(onDisk)
  const latest = useRef(text)
  const timer = useRef(0)
  latest.current = text
  if (onDisk !== had.current && text === had.current) {
    had.current = onDisk
    setText(onDisk)
  }
  const save = async (over = had.current): Promise<boolean> => {
    window.clearTimeout(timer.current)
    const next = latest.current
    if (next === over) return true
    const changed = await attempt(() => api.plan.saveIntent(root, next, over), t('plan.not_saved'))
    if (changed === undefined) return false
    if (changed) {
      setTheirs(changed.changed)
      return false
    }
    had.current = next
    setTheirs(null)
    return true
  }
  const keep = useRef(save)
  keep.current = save
  useEffect(() => () => void keep.current(), [])
  return {
    text, theirs, save,
    write(next: string): void {
      setText(next)
      window.clearTimeout(timer.current)
      if (theirs === null) timer.current = window.setTimeout(() => void keep.current(), PAUSE_MS)
    },
    takeTheirs(): void {
      had.current = theirs!
      setText(theirs!)
      setTheirs(null)
    },
    keepMine: (): Promise<boolean> => save(theirs!)
  }
}

/** The intent: what the user wants, in their words; an agent's questions about it, and the way on to the requirements. */
export function IntentPage({ root, state, stop }: PartProps) {
  const { text, theirs, save, write, takeTheirs, keepMine } = useIntent(root, state.intent)
  const { who } = usePlanAgent()
  const { job, review } = stop
  const asking = state.interview.questions.length > 0
  const isBusy = job !== null && job.state !== 'failed'
  useCommand('editor.save', () => void save())
  const ask = async (what: 'questions' | 'requirements'): Promise<void> => {
    if (await save()) await attempt(() => api.plan.ask(root, { do: what }, who))
  }
  return (
    <PartPage root={root} stop={stop} foot={!asking && !isBusy && (
      <>
        <Button kind="primary" disabled={!text.trim()} onClick={() => void ask('requirements')}>{t(state.requirements.length ? 'plan.update_requirements' : 'plan.derive')}</Button>
        <WhoPicker />
        <span className="grow" />
        <Button kind="ghost" disabled={!text.trim()} tip={t('plan.ask_questions_hint')} onClick={() => void ask('questions')}>{t(state.requirements.length ? 'plan.refine' : 'plan.ask_questions')}</Button>
      </>
    )}>
      {theirs !== null && (
        <Note tone="wait">
          <div className="row gap8 wrap"><span className="grow">{t('plan.intent_changed')}</span><Button small kind="ghost" onClick={takeTheirs}>{t('plan.take_theirs')}</Button><Button small onClick={() => void keepMine()}>{t('plan.keep_mine')}</Button></div>
        </Note>
      )}
      <TextArea bare className={cx(styles.intent, asking && styles.asked)} rows={asking ? 1 : 8} maxRows={400} value={text} onChange={write} onBlur={() => void save()} placeholder={t('plan.start_placeholder')} aria-label={t('flow.step_intent')} />
      {asking && !isBusy && <Questions key={state.interview.questions.map(({ question }) => question).join()} root={root} state={state} />}
      {review?.before && <details className={styles.old}><summary>{t('plan.before')}</summary><p>{review.before}</p></details>}
    </PartPage>
  )
}

/** What the agent wants to know before it writes the intent down. Every question can stay open. */
function Questions({ root, state: { interview: { questions } } }: { root: string; state: PlanState }) {
  const [answers, setAnswers] = useState(() => questions.map(({ answer }) => answer))
  const { who } = usePlanAgent()
  const saved = useRef(answers)
  const save = async (): Promise<void> => {
    if (answers.every((answer, at) => answer === saved.current[at])) return
    saved.current = answers
    await attempt(() => api.plan.saveAnswers(root, answers), t('plan.not_saved'))
  }
  const go = async (): Promise<void> => {
    await save()
    await attempt(() => api.plan.ask(root, { do: 'intent' }, who))
  }
  return (
    <section className={styles.questions} aria-label={t('plan.questions', { n: questions.length })}>
      {questions.map(({ question, suggestion }, at) => (
        <Labelled key={question} label={question}>
          <TextArea rows={1} maxRows={6} autoFocus={at === 0} value={answers[at] ?? ''} placeholder={suggestion} onBlur={() => void save()} onChange={(next) => setAnswers((all) => all.map((one, n) => (n === at ? next : one)))} />
        </Labelled>
      ))}
      <div className="row gap6">
        <Button kind="primary" onClick={() => void go()}>{t('plan.write_intent')}</Button><WhoPicker /><span className="grow" />
        <Button kind="ghost" onClick={() => void attempt(() => api.plan.skipQuestions(root))}>{t('plan.skip_questions')}</Button>
      </div>
    </section>
  )
}
