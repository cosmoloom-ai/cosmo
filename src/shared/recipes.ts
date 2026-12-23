import type { Action, Recipe } from '../core/sc_ai/recipes'

export type { Action, Recipe }

/** One thing Cosmo asks an agent for in source control, and how the user wants it asked. */
export interface RecipeCard {
  action: Action
  /** Answers with a text; the others give an agent work in the folder. */
  writes: boolean
  /** What its words may name in braces. */
  variables: readonly string[]
  /** For every project; null: Cosmo's own way. */
  global: Recipe | null
  /** For this project only. */
  own: Recipe | null
}

export interface RecipeBook {
  cards: RecipeCard[]
  /** Other projects with ways of their own, by folder. */
  others: { folder: string; actions: Action[] }[]
}
