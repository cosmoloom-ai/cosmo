import { AppConfig } from '../../core/config'
import type { Seat } from '../../core/crew'
import { samePath } from '../../core/git'
import { RunSpec, RunState } from '../../core/orchestrator'
import { type Action, recipePrompt, Recipes } from '../../core/sc_ai'
import type { Checkout } from '../../shared/review'
import type { Git } from './index'

/** What an agent is asked to do in a checkout. */
export interface Brief extends Checkout {
  /** This session; null: the one that works there, or a new one. */
  run: string | null
  /** A new one, also when somebody works there. */
  anew?: boolean
  /** Names a new session. */
  title: string
  prompt: string
  /** The user may have a recipe for it: words of their own, and who does it when nobody works there yet. */
  action?: Action
}

/** Hands work to the agent of a checkout; returns the session that has it. */
export function tellAgent({ sessions, checkouts, settings }: Git, { root, cwd, run, anew, title, prompt, action }: Brief): string {
  const orchestrator = sessions.of(root)
  const top = checkouts.top(cwd)
  const recipe = action && Recipes.load().resolve(root, action)
  const words = recipe ? recipePrompt(recipe, prompt, []) : prompt
  const there = anew ? undefined : run ?? orchestrator.runs().filter((one) => RunState.isLive(one.state) && samePath(one.cwd || root, top)).at(-1)?.id
  if (!there) {
    const config = settings.get()
    const usual = AppConfig.defaultSeat(config, 'agent')
    const chosen = recipe?.agent && recipe.agent !== usual.agent ? AppConfig.seatOf(config, recipe.agent, 'agent') : usual
    const seat: Seat = { ...chosen, model: recipe?.model ?? chosen.model, effort: recipe?.effort ?? chosen.effort }
    return orchestrator.start({ ...RunSpec.default(), title, prompt: words, seat, cwd: top, plain: true })
  }
  orchestrator.sendFromChat(there, words, false)
  return there
}
