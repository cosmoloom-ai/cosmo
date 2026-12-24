import type { ReactNode } from 'react'
import { Gallery } from './gallery/gallery'
import { OpenDiagram } from './open_diagram'

/** The gallery, or the diagram `item` on its canvas. `head`: the switch between the views of Diagrams & Screens. */
export const Diagrams = ({ root, item, head }: { root: string; item?: string; head: ReactNode }) =>
  item ? <OpenDiagram key={`${root} ${item}`} root={root} item={item} /> : <Gallery key={root} root={root} head={head} />
