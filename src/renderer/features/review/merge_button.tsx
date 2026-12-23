import { useState } from 'react'
import type { Method } from '../../../core/gh_actions'
import type { MergeChoice } from '../../../shared/hosting'
import type { Checkout, PullBrief } from '../../../shared/review'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine } from '../../kit/menu'
import { WorkingDots } from '../../kit/status'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'

const METHODS: Record<Method, string> = { squash: 'pr.squash', merge: 'pr.merge_commit', rebase: 'pr.rebase' }

interface MergeButtonProps {
  at: Checkout
  pull: Pick<PullBrief, 'number' | 'draft'>
  into: string
  /** Something is still in the way: its checks, a review. */
  waits: boolean
  side?: 'top' | 'bottom'
  className?: string
}

/** Merges the pull request: the click opens the ways the repository allows, its own first, as nobody can take it back. */
export function MergeButton({ at, pull: { number, draft }, into, waits, side = 'bottom', className }: MergeButtonProps) {
  const [choice, setChoice] = useState<MergeChoice | null>(null)
  const [busy, setBusy] = useState(false)
  const during = async (work: () => Promise<unknown>, done: string): Promise<void> => {
    setBusy(true)
    const [ok] = await Promise.all([attempt(async () => (await work(), true), t('review.step_failed'))])
    if (ok) toast({ title: done, tone: 'ok' })
    setBusy(false)
  }
  const load = (open: boolean): void => {
    if (open) void attempt(() => api.hosting.mergeChoice(at, number, into)).then((found) => setChoice(found ?? null))
  }
  const methods = choice?.methods ?? []
  const auto = choice !== null && choice.auto && !choice.waiting && !choice.queue
  return (
    <Menu align="end" side={side} onOpenChange={load} trigger={<Button kind="primary" className={className} disabled={busy}>{busy && <WorkingDots />}{t(waits ? 'review.merge_later' : 'step.merge_pr', { n: number })}<Icon name="chevron-down" size={12} /></Button>}>
      {!choice && <MenuItem disabled>{t('review.asking')}</MenuItem>}
      {choice && draft && <MenuItem icon="circle-check" onClick={() => void during(() => api.hosting.markReady(at, number), t('pr.marked_ready'))}>{t('pr.mark_ready')}</MenuItem>}
      {choice?.waiting && <MenuItem icon="x" onClick={() => void during(() => api.hosting.stopWaiting(at, number, into), t(choice.queue ? 'review.left_queue' : 'pr.auto_disabled'))}>{t(choice.queue ? 'review.leave_queue' : 'pr.disable_auto')}</MenuItem>}
      {choice?.queue && !choice.waiting && methods[0] && (choice.can || choice.auto) && <MenuItem icon="git-merge" onClick={() => void during(() => api.hosting.merge(at, number, methods[0]!, false), t('review.queued', { n: number }))}>{t('review.into_queue')}</MenuItem>}
      {auto && methods.map((method) => <MenuItem key={`auto ${method}`} icon="git-merge" hint={t(METHODS[method])} onClick={() => void during(() => api.hosting.merge(at, number, method, true), t('pr.auto_enabled'))}>{t('review.when_ready')}</MenuItem>)}
      {auto && choice!.can && <MenuLine />}
      {choice?.can && !choice.queue && methods.map((method) => <MenuItem key={method} icon="git-merge" onClick={() => void during(() => api.hosting.merge(at, number, method, false), t('review.pull_merged', { n: number }))}>{t(METHODS[method])}</MenuItem>)}
      {choice && !choice.can && !choice.auto && !choice.waiting && !draft && <MenuItem disabled>{t('review.cannot_merge')}</MenuItem>}
    </Menu>
  )
}
