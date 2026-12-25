import { AppConfig } from '../../core/config'
import { complete, type CompleteOptions, smallModel } from '../../core/providers/complete'
import { installedAgents } from '../../core/providers/detect'
import { type Action, recipePrompt, Recipes } from '../../core/sc_ai'
import type { Settings } from '../settings'

interface DraftOptions extends CompleteOptions {
  /** A cheaper model does it as well: it is taken where the recipe names none. */
  small?: boolean
}

/** Asks an agent for a text (a commit message, a pull request), by the user's recipe for it. */
export async function draft(settings: Settings, root: string, cwd: string, action: Action, prompt: string, values: [string, string][] = [], { small, ...options }: DraftOptions = {}): Promise<string> {
  const config = settings.get()
  const recipe = Recipes.load().resolve(root, action)
  const agent = AppConfig.provider(config, recipe.agent ?? AppConfig.oneshotAgent(config, await installedAgents(config)))
  return complete(agent, recipe.model ?? (small ? smallModel(agent.kind) : ''), recipePrompt(recipe, prompt, values), cwd, options)
}
