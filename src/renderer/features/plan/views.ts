import type { IconName } from '../../kit/icon'
import type { PlanView } from '../../lib/nav'

/** The views of Plan, in the order of the way: `plan.view.<id>` is what each is called. */
export const VIEWS: readonly { id: PlanView; icon: IconName }[] = [
  { id: 'overview', icon: 'route' }, { id: 'tasks', icon: 'list-checks' }, { id: 'diagrams', icon: 'workflow' }, { id: 'contracts', icon: 'braces' }, { id: 'screens', icon: 'panels-top-left' },
  { id: 'manifest', icon: 'scroll-text' }, { id: 'memory', icon: 'brain-circuit' }, { id: 'notes', icon: 'notebook-pen' }
]
