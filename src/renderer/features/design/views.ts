import type { IconName } from '../../kit/icon'
import type { DesignView } from '../../lib/nav'

/** The views of Diagrams & Screens: `design.view.<id>` is what each is called. */
export const VIEWS: readonly { id: DesignView; icon: IconName }[] = [{ id: 'diagrams', icon: 'workflow' }, { id: 'screens', icon: 'panels-top-left' }, { id: 'contracts', icon: 'braces' }]
