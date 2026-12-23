/**
 * Worktree cleanup: removes worktrees nobody needs any more, by rules the user turns on (all off at first).
 *
 * Three rules can mark a worktree: `merged` (all its branch changed is in the base, or its pull request was merged), `unchanged` (no
 * commits beyond the base, after some days without use) and `inactive` (not used for some days, whatever it holds). A marked one is
 * still kept while it is in use or holds work. `evaluate` makes that decision, `preview` shows it for every worktree, and `run` acts on
 * it, looks at each worktree again right before removing it, and files a report.
 */
export { type Blocker, type Candidate, evaluate, Evaluation, KeepCause, Reason, type Waiting } from './cleanup/decide'
export { type GitState, Live, mergedPrs, type MergedPr, scan, terminalsOf } from './cleanup/evidence'
export { type KeepWhen, MAX_DAYS, MIN_DAYS, type Policy, ProjectPolicy, resolve, Rules, type Source } from './cleanup/rules'
export { humanSize, preview, type PreviewRow, run, scheduledDue } from './cleanup/run'
export { type Outcome, policyFor, projectPolicy, Run, type RunRow, setProjectPolicy, Settings, type Trigger } from './cleanup/settings'
