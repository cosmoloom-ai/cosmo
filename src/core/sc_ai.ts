/**
 * Source Control's AI actions: the briefs Cosmo hands an agent (after a refused commit, for a paused merge or rebase, for failed
 * checks), and the recipes that choose the agent, model, effort and prompt of each action.
 */
export { fixChecksPrompt, fixCommitFailurePrompt, resolveConflictsPrompt, summarizeCommitFailure, type PromptFile } from './sc_ai/briefs'
export { Action, Recipe, recipePrompt, Recipes } from './sc_ai/recipes'
