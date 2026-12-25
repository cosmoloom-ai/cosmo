import { create } from 'zustand'
import { goTo } from '../../lib/nav'

/** What is looked for in old conversations. It stays while the user looks at one of them. */
export const useLook = create<{ query: string }>(() => ({ query: '' }))
export const lookFor = (query: string): void => useLook.setState({ query })

/** Opens the page with what was said about something. */
export function lookInChats(query: string): void {
  lookFor(query)
  goTo({ place: 'home', view: 'history' })
}
