import { AppConfig } from '../../core/config'
import { complete } from '../../core/providers/complete'
import { installedAgents } from '../../core/providers/detect'
import { type Action, recipePrompt, Recipes } from '../../core/sc_ai'
import type { Settings } from '../settings'

/** Asks an agent for a text (a commit message, a pull request), by the user's recipe for it. */
export async function draft(settings: Settings, root: string, cwd: string, action: Action, prompt: string, values: [string, string][] = []): Promise<string> {
  const config = settings.get()
  const recipe = Recipes.load().resolve(root, action)
  const agent = AppConfig.provider(config, recipe.agent ?? AppConfig.oneshotAgent(config, await installedAgents(config)))
  return complete(agent, recipe.model ?? '', recipePrompt(recipe, prompt, values), cwd)
}
