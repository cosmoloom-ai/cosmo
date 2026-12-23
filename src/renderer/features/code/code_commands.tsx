import { useCommand } from '../../lib/commands'
import { toggleOverlay, useNav, useRoot } from '../../lib/nav'

type SearchState = typeof import('./search/search_state')
let search: SearchState | null = null
const loadSearch = async (): Promise<SearchState> => (search ??= await import('./search/search_state'))
// It brings the editor along, so it comes once the window has nothing else to do.
requestIdleCallback(() => void loadSearch().catch(() => {}))

function findInFiles({ findInFiles: find }: SearchState): void {
  const { root } = useNav.getState()
  if (root) find(root)
}

/** Finding files and text from anywhere. */
export function CodeCommands() {
  const root = useRoot()
  useCommand('editor.quickOpen', () => toggleOverlay('quickOpen'), root !== null)
  // At once when it can be: letters typed right after the keys belong into the search.
  useCommand('editor.findInFiles', () => (search ? findInFiles(search) : void loadSearch().then(findInFiles)), root !== null)
  return null
}
