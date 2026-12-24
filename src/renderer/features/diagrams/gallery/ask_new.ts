import { create } from 'zustand'
import { goTo } from '../../../lib/nav'

/** Whether the gallery is to open with the dialog for a new diagram. */
export const useNewAsked = create<{ asked: boolean }>(() => ({ asked: false }))

/** From any page: to the diagrams, where the user then sees what is drawn. */
export function newDiagram(): void {
  useNewAsked.setState({ asked: true })
  goTo({ place: 'design', view: 'diagrams' })
}
