/** The text on an edge and the size of its chip. */

import { hwEdgeText } from './hw'
import { stereo } from './kinds'
import type { Edge, Size } from './model'
import { width, wrap, type Font } from './text'

const LABEL_FONT: Font = { size: 11 }
export const LABEL_LINE_H = 15
const MAX_W = 168
const PAD_X = 10

/** What an edge says; null when nothing. */
export function edgeText(e: Edge): string | null {
  switch (e.type) {
    case 'net':
    case 'signal':
    case 'clock':
    case 'reset':
      return hwEdgeText(e)
    case 'call':
    case 'reply':
      return [e.data.order != null && `${e.data.order}:`, e.label].filter(Boolean).join(' ') || null
    case 'wire':
    case 'bus':
    case 'data':
    case 'control':
      return [e.label, e.data.width != null && `[${e.data.width}]`].filter(Boolean).join(' ') || null
    case 'skip':
    case 'attention':
    case 'relationship':
      return e.label || null
  }
  const { trigger, guard, technology } = e.data
  const parts = [stereo(e.type), e.label || trigger, guard && `[${guard.replace(/^[[\]]+|[[\]]+$/g, '')}]`, technology && `[${technology}]`]
  return parts.filter(Boolean).join(' ') || null
}

/** Lines of a label as drawn: at most three. */
export const labelLines = (text: string): string[] => wrap(text, LABEL_FONT, MAX_W - PAD_X, 3)

/** Size of a label's chip as drawn. */
export function labelSize(text: string): Size {
  const lines = labelLines(text)
  const widest = Math.max(...lines.map((l) => width(l, { ...LABEL_FONT, bold: true })))
  return { w: Math.min(MAX_W, widest + PAD_X), h: lines.length * LABEL_LINE_H + 2 }
}
