import type { Step } from '../../../core/pipeline'
import { attempt } from '../../kit/toasts'
import { api } from '../../lib/ipc'
import { goTo, openOverlay } from '../../lib/nav'

/** Opens the New task window with a request about what is on screen; the user finishes it and chooses who does it. */
export const askAgent = (prefill: string): void => openOverlay('launcher', { prefill, stay: true })

/** Takes a design step into the plan and shows its page. */
export const planStep = (root: string, step: Step): Promise<void | undefined> => attempt(async () => {
  await api.plan.setStep(root, step, true)
  goTo({ place: 'plan', view: 'overview', item: step })
})
