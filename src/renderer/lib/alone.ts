import type { Page, Shown } from '../../shared/page'

const asked = new URLSearchParams(window.location.search)

/** The strip over all apps that says an agent uses the computer. */
export const IS_SIGN = asked.get('view') === 'sign'

/** The page this window shows and nothing else, as it was opened; null in the main window. */
export const ALONE: Shown | null = asked.get('view') === 'page' ? { root: asked.get('root')!, page: JSON.parse(asked.get('page')!) as Page } : null
