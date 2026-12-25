import type { ReactNode } from 'react'
import type { Outcome, PullState, Verdict } from '../../../shared/forge'
import { Field } from '../../kit/field'
import { Icon, type IconName } from '../../kit/icon'
import { Busy } from '../../kit/status'
import { toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import type { RemoteError } from '../../lib/ipc'
import { openOverlay, type Overlays } from '../../lib/nav'
import { tellSent } from '../review/notes'
import styles from './git.module.css'

const OUTCOMES: Record<Outcome, [icon: IconName, color: string, says: string]> = {
  passed: ['circle-check', 'var(--done)', 'git.passed'], failed: ['circle-x', 'var(--err)', 'git.failed'],
  running: ['circle-dashed', 'var(--run)', 'git.running'], skipped: ['circle-slash', 'var(--fg3)', 'forge.skipped']
}
/** How a check or a run went, by shape, colour and word. */
export function OutcomeIcon({ state, size = 14 }: { state: Outcome; size?: number }) {
  const [icon, color, says] = OUTCOMES[state]
  return <span className="fixed row" role="img" aria-label={t(says)} data-tip={t(says)}><Icon name={icon} size={size} color={color} /></span>
}

export const PULL_STATES: Record<PullState, [icon: IconName, color: string, says: string]> = {
  open: ['git-pull-request', 'var(--done)', 'forge.open'], draft: ['git-pull-request', 'var(--fg3)', 'git.draft_pr'],
  merged: ['git-merge', 'var(--t-violet)', 'git.merged'], closed: ['git-pull-request', 'var(--err)', 'git.closed']
}
export const VERDICTS: Record<Exclude<Verdict, null>, [icon: IconName, color: string, says: string]> = {
  approved: ['check', 'var(--done)', 'git.approved'], changes: ['file-pen', 'var(--err)', 'git.changes_requested'], needed: ['eye', 'var(--fg3)', 'pr.review_needed']
}

/** Something is asked for over the network; what comes at once shows no sign of it. */
export const Waiting = () => <div className={styles.waiting}><Busy>{t('git.loading')}</Busy></div>

interface FilterProps {
  query: string
  onQuery: (query: string) => void
  label: string
  /** Asks the service itself for what was typed. */
  onEnter?: () => void
  /** What else narrows the list. */
  children?: ReactNode
}
/** Over a list: what it is narrowed to. */
export const ListFilter = ({ query, onQuery, label, onEnter, children }: FilterProps) => (
  <div className={styles.tools}>
    <Field small icon="search" value={query} onChange={onQuery} placeholder={label} aria-label={label} onEnter={onEnter} onEscape={query ? () => onQuery('') : undefined} />
    {children}
  </div>
)

/** What a list says that has nothing, or nothing that fits. */
export const NoRows = ({ children }: { children: ReactNode }) => <div className={styles.quiet}>{children}</div>

/** Hands something of a branch to an agent. A branch that is not on this computer needs a worktree first: that is offered. */
export async function askAgent(root: string, work: () => Promise<string>, worktree: Overlays['worktree']['create']): Promise<void> {
  try {
    tellSent(t('forge.agent_has_it'), await work(), { root, cwd: root }, null)
  } catch (reason) {
    offerTree(reason, worktree)
  }
}

/** Says why an agent cannot have it; where only the branch is missing on this computer, a worktree of it is one click away. */
export function offerTree(reason: unknown, worktree: Overlays['worktree']['create']): void {
  const { kind, message } = reason as RemoteError
  const offer = kind === 'no_checkout' && worktree ? [{ label: t('forge.new_worktree'), run: () => openOverlay('worktree', { create: worktree }) }] : []
  toast({ title: message, tone: offer.length > 0 ? 'info' : 'err', stay: 10_000, actions: offer })
}
