import path from 'node:path'
import { configDir } from '../config/dir'
import { key as repositoryKey } from '../config/workspace_trust'
import { AgentKind, Effort } from '../providers'
import { readJson, updateJson } from '../store'
import { fields, optStr } from '../util/fields'

/** Each action: the key of its name in the locales, and the placeholders its template can use. */
const ACTIONS = {
  commitMessage: { key: 'recipe.commit_message', variables: ['basePrompt', 'branch', 'stagedFiles', 'stagedPatch', 'linkedIssue'] },
  pullRequest: {
    key: 'recipe.pull_request',
    variables: ['basePrompt', 'branch', 'baseBranch', 'currentTitle', 'currentBody', 'commitSummary', 'changedFiles', 'patch', 'linkedIssue']
  },
  fixCommitFailure: { key: 'recipe.fix_commit', variables: ['basePrompt'] },
  resolveConflicts: { key: 'recipe.resolve_conflicts', variables: ['basePrompt'] },
  fixChecks: { key: 'recipe.fix_checks', variables: ['basePrompt'] },
  resolveComments: { key: 'recipe.resolve_comments', variables: ['basePrompt'] },
  updateDesigns: { key: 'recipe.update_designs', variables: ['basePrompt'] }
} as const

/** What Cosmo asks an agent for by itself: in source control, and for Diagrams & Screens. */
export type Action = keyof typeof ACTIONS

export const Action = {
  ALL: Object.keys(ACTIONS) as readonly Action[],
  key: (action: Action): string => ACTIONS[action].key,
  variables: (action: Action): readonly string[] => ACTIONS[action].variables,
  /** Answers with text (a draft) rather than starting an agent in the worktree. */
  isText: (action: Action): boolean => action === 'commitMessage' || action === 'pullRequest' || action === 'updateDesigns'
}

/** How one action runs. What is null falls through: repository, then global, then Cosmo's default (the default agent, `{basePrompt}`). */
export interface Recipe {
  agent: AgentKind | null
  model: string | null
  effort: Effort | null
  /** The prompt, with `{basePrompt}` and the action's placeholders. */
  template: string | null
}

const filled = (text: string | null): string | null => (text?.trim() ? text : null)

export const Recipe = {
  default: (): Recipe => ({ agent: null, model: null, effort: null, template: null }),
  /** What a newer Cosmo saved and this one does not know reads as not set. */
  from(raw: unknown): Recipe {
    const f = fields(raw)
    const [agent, effort] = [optStr(f.agent), optStr(f.effort)]
    return {
      agent: agent === null ? null : AgentKind.fromId(agent),
      model: optStr(f.model),
      effort: effort === null ? null : Effort.from(effort),
      template: optStr(f.template)
    }
  },
  isEmpty: (r: Recipe): boolean => r.agent === null && r.model === null && r.effort === null && filled(r.template) === null
}

type ActionMap = Map<Action, Recipe>

/** Recipes for actions of a newer Cosmo are left out. */
function readActions(raw: unknown): ActionMap {
  const f = fields(raw)
  return new Map(Action.ALL.filter((action) => f[action] !== undefined).map((action) => [action, Recipe.from(f[action])]))
}

function put(map: ActionMap, action: Action, recipe: Recipe): void {
  if (Recipe.isEmpty(recipe)) map.delete(action)
  else map.set(action, recipe)
}

const actionsToJson = (map: ActionMap): unknown =>
  Object.fromEntries(
    Action.ALL.flatMap((action) => {
      const recipe = map.get(action)
      return recipe ? [[action, Object.fromEntries(Object.entries(recipe).filter(([, value]) => value !== null))]] : []
    })
  )

const file = (): string => path.join(configDir(), 'source-control-ai.json')

/** All recipes: global ones, and per repository. They are kept in Cosmo's settings folder, never inside a repository. */
export class Recipes {
  global: ActionMap = new Map()
  /** By the repository root's `workspace_trust.key`. */
  repos = new Map<string, ActionMap>()

  static from(raw: unknown): Recipes {
    const f = fields(raw)
    const recipes = new Recipes()
    recipes.global = readActions(f.global)
    recipes.repos = new Map(Object.entries(fields(f.repos)).map(([repo, actions]) => [repo, readActions(actions)]))
    return recipes
  }

  static load(): Recipes {
    return readJson(file(), Recipes.from)
  }

  /** Change the saved recipes as they are now, whoever saved them last. */
  static update(change: (recipes: Recipes) => void): void {
    updateJson(file(), Recipes.from, change)
  }

  /** A repository's own recipe for `action`. */
  repo(root: string, action: Action): Recipe | null {
    return this.repos.get(repositoryKey(root))?.get(action) ?? null
  }

  setGlobal(action: Action, recipe: Recipe): void {
    put(this.global, action, recipe)
  }

  setRepo(root: string, action: Action, recipe: Recipe): void {
    const key = repositoryKey(root)
    const own = this.repos.get(key) ?? new Map()
    put(own, action, recipe)
    if (own.size) this.repos.set(key, own)
    else this.repos.delete(key)
  }

  /** The recipe in effect in `root`: its own over the global one. */
  resolve(root: string | null, action: Action): Recipe {
    const under = this.global.get(action) ?? Recipe.default()
    const own = root === null ? null : this.repo(root, action)
    if (!own) return { ...under }
    // A model and an effort are those of an agent: another one does not take them over.
    const same = own.agent === null || own.agent === under.agent
    return {
      agent: own.agent ?? under.agent,
      model: filled(own.model) ?? (same ? under.model : null),
      effort: own.effort ?? (same ? under.effort : null),
      template: filled(own.template) ?? under.template
    }
  }

  /** Repositories with recipes of their own, and the actions these are for. */
  overrides(): [repository: string, actions: Action[]][] {
    return this.sortedRepos().map(([repo, own]) => [repo, Action.ALL.filter((action) => own.has(action))])
  }

  toJSON(): unknown {
    return { global: actionsToJson(this.global), repos: Object.fromEntries(this.sortedRepos().map(([repo, own]) => [repo, actionsToJson(own)])) }
  }

  private sortedRepos(): [string, ActionMap][] {
    return [...this.repos].filter(([, own]) => own.size).sort(([a], [b]) => (a < b ? -1 : 1))
  }
}

/** What a recipe sends: its template filled in, or the built-in prompt. Unknown placeholders stay as written. */
export function recipePrompt(recipe: Recipe, basePrompt: string, vars: [name: string, value: string][]): string {
  const values = new Map([['basePrompt', basePrompt], ...vars])
  return filled(recipe.template)?.replace(/\{([A-Za-z0-9_]+)\}/g, (written, name: string) => values.get(name) ?? written) ?? basePrompt
}
