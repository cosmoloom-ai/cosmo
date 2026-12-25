import { memo } from 'react'
import { Kind } from '../../../core/diagrams/kinds'
import { lookOf, symbolOf } from '../../../core/diagrams/shapes'
import { iconPath } from './paint/icons'

/** One of the icons drawings use, as an element. */
const Drawn = memo(function Drawn({ name, size }: { name: string; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={iconPath({ kind: 'lucide', name })?.d} />
    </svg>
  )
})

/** The icon of a kind of diagram; a kind this version does not know has one too. */
export function KindIcon({ kind, size = 14 }: { kind: string; size?: number }) {
  const known = Kind.fromId(kind)
  return <Drawn name={known ? Kind.icon(known) : 'pen-tool'} size={size} />
}

/** What a type of box looks like: the symbol it is drawn as, or its icon. */
export const TypeIcon = memo(function TypeIcon({ type, size = 14 }: { type: string; size?: number }) {
  const symbol = symbolOf(type)
  if (!symbol) return <Drawn name={lookOf(type)?.icon ?? 'box'} size={size} />
  const { w, h, body, lines, solid } = symbol
  return (
    <svg width={size * 1.5} height={size} viewBox={`-1 -1 ${w + 2} ${h + 2}`} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" aria-hidden>
      {[body, lines].map((d, i) => d && <path key={i} d={d} vectorEffect="non-scaling-stroke" />)}
      {solid && <path d={solid} fill="currentColor" stroke="none" />}
    </svg>
  )
})
