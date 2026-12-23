import * as home from '../../core/home'
import { key } from '../../core/config/workspace_trust'
import { Action, type Recipe, Recipes } from '../../core/sc_ai'
import type { RecipeBook } from '../../shared/recipes'

/** How agents are asked for commit messages, pull requests and repairs. */
export const recipesFeature = () => ({
  call: {
    /** All of them, seen from a project; without one those for every project. */
    book(root: string | null): RecipeBook {
      const recipes = Recipes.load()
      return {
        cards: Action.ALL.map((action) => ({
          action, writes: Action.isText(action), variables: Action.variables(action), global: recipes.global.get(action) ?? null, own: root === null ? null : recipes.repo(root, action)
        })),
        others: recipes.overrides().filter(([folder]) => root === null || folder !== key(root)).map(([folder, actions]) => ({ folder: home.short(folder), actions }))
      }
    },
    /** For one project, or for all without one. An empty recipe takes it away. */
    save: (root: string | null, action: Action, recipe: Recipe): void => Recipes.update((recipes) => (root === null ? recipes.setGlobal(action, recipe) : recipes.setRepo(root, action, recipe)))
  }
})
