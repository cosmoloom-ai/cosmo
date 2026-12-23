import type { DiagramRef } from '../../../../shared/diagrams'
import { api } from '../../../lib/ipc'
import { currentTheme } from '../../../lib/theme'
import { pictures } from '../engine/client'
import { lookOf } from '../paint/look'

/** Size of a small picture in points. */
export const PICTURE = { w: 320, h: 180 } as const
/** Pictures kept; each takes about a megabyte. */
const MOST = 60
/** Diagrams that are read and drawn at once. */
const AT_ONCE = 2

const kept = new Map<string, ImageBitmap | null>()
interface Wanted {
  id: string
  ref: DiagramRef
  done: (picture: ImageBitmap | null) => void
}
let queue: Wanted[] = []
let running = 0

const idOf = ({ root, key }: DiagramRef, version: string): string => {
  const { dark, colors } = currentTheme()
  return [root, key, version, dark, colors.sheet, colors.fg, devicePixelRatio].join('\n')
}

/** The picture if it is there already; undefined when it has to be made. */
export const knownPicture = (ref: DiagramRef, version: string): ImageBitmap | null | undefined => kept.get(idOf(ref, version))

/** Asks for a picture; the last asked for comes first, for it is what is looked at now. Returns what gives it up. */
export function wantPicture(ref: DiagramRef, version: string, done: (picture: ImageBitmap | null) => void): () => void {
  const wanted: Wanted = { id: idOf(ref, version), ref, done }
  queue.push(wanted)
  void work()
  return () => { queue = queue.filter((other) => other !== wanted) }
}

async function work(): Promise<void> {
  if (running >= AT_ONCE) return
  const next = queue.pop()
  if (!next) return
  running++
  try {
    next.done(kept.has(next.id) ? kept.get(next.id)! : await make(next))
  } finally {
    running--
    void work()
  }
}

async function make({ id, ref }: Wanted): Promise<ImageBitmap | null> {
  const file = await api.diagrams.read(ref).catch(() => null)
  const scale = devicePixelRatio
  const look = lookOf(currentTheme())
  // The card is a surface of its own, a little off the page.
  const picture = file && (await pictures.ask('thumbnail', { diagram: file.diagram, look, w: Math.round(PICTURE.w * scale), h: Math.round(PICTURE.h * scale), scale }).catch(() => null))
  kept.set(id, picture)
  if (kept.size > MOST) {
    const [oldest, old] = kept.entries().next().value!
    kept.delete(oldest)
    old?.close()
  }
  return picture
}
