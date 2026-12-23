import { type ReactNode, useState } from 'react'
import type { Changes, Checkout, Step, StepKind } from '../../../shared/review'
import { Confirm } from '../../kit/dialog'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, type RemoteError } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { showPull } from '../git/places'
import { CleanUp } from './clean_up'
import { tellSent } from './notes'
import { PullForm } from './pull_form'

/** What the button of a step says: what will happen. */
export const stepLabel = ({ kind, n, into }: Step, { paused }: Changes): string =>
  t(`step.${kind}`, { n, into: into ?? '', op: paused ? t(`review.op_${paused}`) : '' })

/** Where things stand, beside the button. */
export function stepText(step: Step | null, { rows, branch, upstream, base }: Changes): string {
  if (step === null) return t(rows.some(({ part }) => part === 'staged' || part === 'changed') ? 'review.others_only' : upstream ? 'review.level' : rows.length > 0 ? 'review.all_committed' : 'review.nothing', { name: upstream?.name ?? '' })
  if (step.waits) return t(step.waits)
  return t(`step.${step.kind}_text`, { n: step.n, name: upstream?.name ?? '', branch: branch ?? '', into: step.into ?? base ?? '' })
}

/** What a step says takes the place of what the one before said: once a commit is pushed there is no way back from it. */
export const STEP_TOAST = 'git-step'

/** Says what was done, with the way back. */
export function tellDone(title: string, undo: string | null, { detail, id, undone }: { detail?: string; id?: string; undone?: () => void } = {}): void {
  const back = async (id: string): Promise<void> => {
    if (await attempt(async () => (await api.review.undo(id), true))) undone?.()
  }
  toast({ ...(id && { id }), title, detail, tone: 'ok', ...(undo !== null && { stay: 8000, actions: [{ label: t('common.undo'), run: () => void back(undo) }] }) })
}

export interface Steps {
  /** The step that runs now. */
  busy: StepKind | null
  act: (kind: StepKind) => void
  /** Stops the step that runs now; null for one that cannot be stopped. */
  stop: (() => void) | null
  /** The question or the form a step opened. */
  dialog: ReactNode
}

const SYNCS = { pull: 'pull', sync: 'sync', push: 'push', publish: 'publish' } as const

/** The steps that lead a branch on, all but the commit, which has a message. */
export function useSteps(at: Checkout, run: string | null, changes: Changes | undefined): Steps {
  const [busy, setBusy] = useState<StepKind | null>(null)
  const [asked, setAsked] = useState<'open_pr' | 'force_push' | 'clean_up' | null>(null)
  const { branch, upstream, pull } = changes ?? { branch: null, upstream: null, pull: null }

  const during = async (kind: StepKind, work: () => Promise<unknown>): Promise<void> => {
    if (busy) return
    setBusy(kind)
    await attempt(work, t('review.step_failed'))
    setBusy(null)
  }
  const merge = async (): Promise<void> => {
    try {
      const { into, undo } = await api.git.merge(at)
      tellDone(t('review.merged_into', { into }), undo, { id: STEP_TOAST })
    } catch (error) {
      if ((error as RemoteError).kind !== 'merge_conflicts') throw error
      const { files } = (error as RemoteError).data as { files: string[] }
      toast({ title: t('review.merge_stopped', { n: files.length }), detail: files.slice(0, 5).join('\n'), stay: 12_000, actions: [{ label: t('step.update', { into: changes?.base ?? '' }), run: () => act('update') }] })
    }
  }
  const act = (kind: StepKind): void => {
    if (kind === 'open_pr' || kind === 'force_push' || kind === 'clean_up') setAsked(kind)
    else if (kind === 'merge_pr') void (pull ? showPull(at, `github:${pull.number}`) : goTo({ place: 'git', view: 'pulls' }, at.root))
    else if (kind === 'resolve') void during(kind, async () => tellSent(t('review.asked_resolve'), await api.review.askToResolve(at, run), at, run))
    else if (kind === 'fix_checks') void during(kind, async () => pull && tellSent(t('review.asked_checks'), await api.hosting.askToFixChecks(at, run, pull.number), at, run))
    else if (kind === 'continue') void during(kind, () => api.git.goOn(at))
    else if (kind === 'merge') void during(kind, merge)
    else if (kind === 'update') void during(kind, async () => toast(await api.git.update(at) ? { id: STEP_TOAST, title: t('review.updated'), tone: 'ok' } : { id: STEP_TOAST, title: t('review.update_stopped'), detail: t('review.update_stopped_hint') }))
    else if (kind !== 'commit') void during(kind, async () => await api.git.sync(at, SYNCS[kind]) && toast({ id: STEP_TOAST, title: t(`step.${kind}_done`, { name: upstream?.name ?? branch ?? '' }), tone: 'ok' }))
  }
  const close = (): void => setAsked(null)
  const dialog = asked === 'open_pr' ? <PullForm at={at} onClose={close} />
    : asked === 'clean_up' ? <CleanUp at={at} branch={branch} onClose={close} />
    : asked === 'force_push' ? <Confirm danger title={t('review.force_title', { name: upstream?.name ?? '' })} text={t('review.force_text', { n: upstream?.ahead ?? 0 })} action={t('sc.force_push')} onClose={close} onConfirm={async () => void (await api.git.sync(at, 'force_push') && toast({ id: STEP_TOAST, title: t('step.push_done', { name: upstream?.name ?? '' }), tone: 'ok' }))} />
    : null
  const stop = busy !== null && busy in SYNCS ? () => void attempt(() => api.git.stopSync(at)) : null
  return { busy, act, stop, dialog }
}
