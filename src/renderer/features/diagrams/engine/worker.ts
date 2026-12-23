/** Draws and lays out diagrams away from the window's thread. */

import extFont from '../../../../../resources/assets/fonts/Geist-latin-ext-normal.woff2?url'
import font from '../../../../../resources/assets/fonts/Geist-latin-normal.woff2?url'
import monoFont from '../../../../../resources/assets/fonts/JetBrainsMono-400.ttf?url'
import { arrangeAll, arrangeForView, placeMissing } from '../../../../core/diagrams/layout'
import type { Diagram } from '../../../../core/diagrams/model'
import { build } from '../../../../core/diagrams/scene'
import { parse } from '../../../../core/mermaid_parse'
import { paintPicture } from '../paint/picture'
import { toDrawn } from './drawn'
import type { Question, Reply, TaskName, Tasks } from './protocol'

const scope = self as unknown as { postMessage(reply: Reply, transfer?: Transferable[]): void; onmessage: ((event: MessageEvent<Question>) => void) | null; fonts: FontFaceSet }

let texts: Record<string, string> = {}
const t = (key: string): string => texts[key] ?? key

const LATIN_EXT = 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+1E00-1E9F,U+1EF2-1EFF,U+20A0-20AB,U+20AD-20C0'
let fonts: Promise<unknown> | null = null
/** The fonts of small pictures, loaded with the first one. */
function loadFonts(): Promise<unknown> {
  return (fonts ??= Promise.all([
    new FontFace('Geist', `url(${extFont})`, { weight: '100 900', unicodeRange: LATIN_EXT }),
    new FontFace('Geist', `url(${font})`, { weight: '100 900' }),
    new FontFace('JetBrains Mono', `url(${monoFont})`)
  ].map(async (face) => scope.fonts.add(await face.load()))).catch(() => null))
}

const RUN: { [Name in TaskName]: (ask: Tasks[Name]['ask']) => Tasks[Name]['answer'] | Promise<Tasks[Name]['answer']> } = {
  texts: (next) => {
    texts = next
    return null
  },
  draw: ({ diagram, icons }) => toDrawn(build(diagram, { t, packIcon: (n) => icons[n.id] ?? null })),
  view: (diagram) => arrangeForView(diagram),
  place: (diagram) => placeMissing(diagram),
  arrange: (diagram) => arrangeAll(diagram),
  mermaid: (text) => parse(text),
  async thumbnail({ diagram, look, w, h, scale }) {
    await loadFonts()
    const [placed] = arrangeForView(diagram)
    const { items, extent } = build(placed as Diagram, { t })
    if (!items.length) return null
    const canvas = new OffscreenCanvas(w, h)
    await paintPicture(canvas.getContext('2d')!, items, extent, look, scale)
    return canvas.transferToImageBitmap()
  }
}

scope.onmessage = async ({ data: { id, task, ask } }) => {
  try {
    const answer = await (RUN[task] as (ask: unknown) => unknown)(ask)
    scope.postMessage({ id, answer }, answer instanceof ImageBitmap ? [answer] : [])
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  }
}
