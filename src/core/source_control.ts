/**
 * Commit, push and pull request for one checkout: where its branch stands, the one action the panel offers next, the steps "Create PR"
 * runs first on a branch that is not ready, the composer's starting title and body, and the prompts of the AI drafts.
 *
 * Commit takes what is staged; with nothing staged the next action is Stage all. A branch whose remote copy holds only older versions of
 * its commits is offered Force push with lease; a plain push never falls back to forcing.
 */
export { cleanCommitMessage, commitMessagePrompt, parsePrFields, type PrFields, prFieldsPrompt } from './source_control/drafts'
export { canCreatePr, createPrIntent, type Kind, type Prepare, type Primary, primary, PrKnown } from './source_control/ladder'
export { commitsSince, prTemplate, seed, type SeedCommit } from './source_control/seed'
export { BranchState, branchState, defaultBaseRef, normalizeBaseRef, type Upstream } from './source_control/state'
export { amend, commitAll, CommitFailure, commitStaged, fetch, prepare, publish, pull, push, runAction } from './source_control/steps'
