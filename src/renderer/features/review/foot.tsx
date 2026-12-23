import { type ReactNode, useState } from 'react'
import { create } from 'zustand'
import type { Changes, Checkout, PullBrief } from '../../../shared/review'
import { Button, IconButton } from '../../kit/button'
import { TextArea } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { WorkingDots } from '../../kit/status'
import { useToastLift } from '../../kit/toast_lift'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, type RemoteError, useLive } from '../../lib/ipc'
import { showPull } from '../git/places'
import { MergeButton } from './merge_button'
import { tellSent } from './notes'
import styles from './review.module.css'
import { STEP_TOAST, stepLabel, type Steps, stepText, tellDone } from './steps'

/** What is written for a checkout's next commit stays while the user looks at something else. */
const useWritten = create<Readonly<Record<string, string>>>(() => ({}))
/** Checkouts that had a commit from here: the session's title has served as a message there. */
const committed = new Set<string>()

const Bar = ({ children }: { children: ReactNode }) => <footer ref={useToastLift<HTMLElement>()} className={styles.foot}>{children}</footer>

/** The foot of the changes: what comes next, as one button, and what it needs. */
export function Foot({ at, run, changes, steps }: { at: Checkout; run: string | null; changes: Changes; steps: Steps }) {
  const { step } = changes
  if (step?.kind === 'commit') return <Commit key={at.cwd} at={at} run={run} changes={changes} />
  return (
    <Bar>
      <div className={styles.says}>{changes.pull && step?.kind !== 'clean_up' ? <PullLine at={at} pull={changes.pull} /> : <span className="cut" data-tip-when="cut" data-tip={stepText(step, changes)}>{stepText(step, changes)}</span>}</div>
      {steps.stop && <Button kind="ghost" className={styles.late} onClick={steps.stop}>{t('common.cancel')}</Button>}
      {step?.kind === 'merge_pr' && changes.pull
        ? <MergeButton at={at} side="top" className={styles.main} pull={changes.pull} into={step.into ?? ''} waits={step.waits !== null} />
        : step && <Button kind="primary" className={styles.main} disabled={steps.busy !== null || step.waits !== null} onClick={() => steps.act(step.kind)}>{steps.busy === step.kind && <WorkingDots />}{stepLabel(step, changes)}</Button>}
    </Bar>
  )
}

function Commit({ at, run, changes }: { at: Checkout; run: string | null; changes: Changes }) {
  const title = useLive(live.sessions.run, run === null ? null : { root: at.root, id: run })?.title ?? ''
  const isFirst = !committed.has(at.cwd) && !changes.rows.some(({ part }) => part === 'committed')
  const message = useWritten((written) => written[at.cwd])
  const [busy, setBusy] = useState<'write' | 'commit' | null>(null)
  const [failed, setFailed] = useState<{ output: string; message: string } | null>(null)
  const [detail, setDetail] = useState(false)
  const text = message ?? (isFirst ? title : '')
  const step = changes.step!

  const change = (next: string): void => useWritten.setState({ [at.cwd]: next })
  const write = async (): Promise<string | undefined> => {
    setBusy('write')
    const draft = await attempt(() => api.review.draftMessage(at), t('review.no_message'))
    if (draft) change(draft)
    setBusy(null)
    return draft
  }
  const commit = async (): Promise<void> => {
    if (busy) return
    const words = text.trim() || (await write())
    if (!words) return
    setBusy('commit')
    setFailed(null)
    try {
      const { subject, files, undo } = await api.review.commit(at, run, words)
      committed.add(at.cwd)
      change('')
      // Its words come back with the files.
      tellDone(t('review.committed', { n: files }), undo, { id: STEP_TOAST, detail: subject, undone: () => change(words) })
    } catch (error) {
      const { kind, data, message: why } = error as RemoteError
      if (kind === 'commit_failed') setFailed(data as { output: string; message: string })
      else toast({ title: t('review.commit_failed'), detail: why, tone: 'err', stay: 10_000 })
    }
    setBusy(null)
  }
  const fix = async (): Promise<void> => {
    const to = await attempt(() => api.review.askToFixCommit(at, run, failed!.message, failed!.output))
    tellSent(t('review.asked_fix'), to, at, run)
    if (to) setFailed(null)
  }
  return (
    <>
      {failed && (
        <div className={styles.failed} role="alert">
          <b>{t('review.commit_refused')}</b>
          <pre>{detail ? failed.output : failed.output.trim().split('\n').slice(-6).join('\n')}</pre>
          <div>
            <Button small kind="ghost" onClick={() => setDetail(!detail)}>{t(detail ? 'sc.hide_details' : 'sc.show_details')}</Button>
            <Button small kind="ghost" onClick={() => setFailed(null)}>{t('common.close')}</Button>
            <Button small onClick={() => void fix()}>{t('review.let_agent_fix')}</Button>
          </div>
        </div>
      )}
      <Bar>
        <div className={styles.message}>
          <TextArea
            bare rows={1} maxRows={8} value={text} onChange={change} aria-label={t('sc.message_placeholder')} placeholder={t(busy === 'write' ? 'review.writing' : 'review.message_hint')} disabled={busy === 'commit'}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return
              event.preventDefault()
              void commit()
            }}
          />
          <IconButton icon="sparkles" size={28} iconSize={14} tip={t('review.write_message')} disabled={busy !== null} onClick={() => void write()} />
        </div>
        <Button kind="primary" className={styles.main} disabled={busy !== null} onClick={() => void commit()}>{busy && <WorkingDots />}{stepLabel(step, changes)}</Button>
      </Bar>
    </>
  )
}

/** The branch's pull request: its number, its name, and how its checks and reviews stand. */
function PullLine({ at, pull }: { at: Checkout; pull: PullBrief }) {
  const { number, title, checks: { passed, failed, running }, review, draft } = pull
  const [icon, color, says] = failed > 0 ? ['circle-x', 'var(--err)', t('git.failed_n', { n: failed })] as const
    : running > 0 ? ['circle-dashed', 'var(--run)', t('git.pending_n', { n: running })] as const
    : passed > 0 ? ['circle-check', 'var(--done)', t('review.checks_passed')] as const : [null, '', ''] as const
  const verdict = draft ? t('git.draft_pr') : review === 'APPROVED' ? t('git.approved') : review === 'CHANGES_REQUESTED' ? t('git.changes_requested') : review === 'REVIEW_REQUIRED' ? t('pr.review_needed') : ''
  return (
    <button type="button" className={styles.pull} data-tip={title} onClick={() => void showPull(at, `github:${number}`)}>
      <Icon name={pull.state === 'merged' ? 'git-merge' : 'git-pull-request'} size={14} /><b>#{number}</b>
      {icon && <span className={styles.checks}><Icon name={icon} size={13} color={color} />{says}</span>}
      {verdict && <span className="cut dim">{verdict}</span>}
    </button>
  )
}
