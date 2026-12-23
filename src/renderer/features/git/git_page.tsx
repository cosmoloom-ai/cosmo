import { type ComponentType, useCallback } from 'react'
import { PageHead } from '../../app/page_head'
import type { PageProps } from '../../app/pages'
import { Button } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { t } from '../../lib/i18n'
import { type GitView, goTo, openOverlay } from '../../lib/nav'
import { LowBudget } from './budget'
import { CiView } from './ci_view'
import { ChangesView } from './changes_view'
import styles from './git.module.css'
import { HistoryView } from './history_view'
import { IssuesView } from './issues_view'
import { IssueSourceSelect, RepositorySelect, useCounts, useHas } from './places'
import { PullsView } from './pulls_view'

export interface ViewProps {
  root: string
  /** What is picked in the view, as the page's address names it. */
  item: string | null
  pick: (item: string | null) => void
}

const VIEWS: Record<GitView, ComponentType<ViewProps>> = { changes: ChangesView, history: HistoryView, pulls: PullsView, issues: IssuesView, ci: CiView }
const LABELS: Record<GitView, string> = { changes: 'git.changes', history: 'git.history', pulls: 'git.pulls', issues: 'git.issues', ci: 'git.ci' }

/** The repository: what is changed in all its checkouts, what happened in it, and what goes on around it. */
export default function GitPage({ workspace: { root }, page: { view, item } }: PageProps<'git'>) {
  const View = VIEWS[view]
  const pick = useCallback((next: string | null) => goTo({ place: 'git', view, ...(next !== null && { item: next }) }, root), [view, root])
  const hasRuns = useHas(root, 'runs')
  const counts = useCounts(root)
  const picking = { root, item: item ?? null, onChange: () => pick(null) }
  const controls = view === 'issues' ? <IssueSourceSelect {...picking} /> : view === 'pulls' ? <RepositorySelect {...picking} part="pulls" /> : view === 'ci' ? <RepositorySelect {...picking} part="runs" />
    : <Button small kind="ghost" icon="folder-git-2" onClick={() => openOverlay('worktree', {})}>{t('forge.worktrees')}</Button>
  const views = (Object.keys(VIEWS) as GitView[]).filter((one) => one !== 'ci' || hasRuns || view === 'ci')
  return (
    <>
      <PageHead title={t('place.git')} controls={<>{view !== 'changes' && view !== 'history' && <LowBudget root={root} />}{controls}</>}>
        <Segments label={t('place.git')} value={view} items={views.map((value) => ({ value, label: t(LABELS[value]), count: value === 'pulls' || value === 'issues' ? counts[value] : undefined }))} onChange={(next) => goTo({ place: 'git', view: next }, root)} />
      </PageHead>
      <div className={styles.page}><View key={view} root={root} item={item ?? null} pick={pick} /></div>
    </>
  )
}
