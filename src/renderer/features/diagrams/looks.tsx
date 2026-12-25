import { memo, useSyncExternalStore } from 'react'
import { Kind } from '../../../core/diagrams/kinds'
import { lookOf, symbolOf } from '../../../core/diagrams/shapes'
import type { Symbol } from '../../../core/diagrams/symbols'
import { currentTheme, onTheme } from '../../lib/theme'
import { iconPath } from './paint/icons'
import { lookOf as colorsOf } from './paint/look'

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

/** A picture as it is on the canvas, in the colours of the theme: larger than an icon, in the same room. */
function Picture({ symbol: { w, h, layers }, size }: { symbol: Symbol; size: number }) {
  const { colors } = colorsOf(useSyncExternalStore(onTheme, currentTheme))
  return (
    <svg width={size * 2} height={size * 1.4} viewBox={`-1 -1 ${w + 2} ${h + 2}`} strokeLinejoin="round" style={{ margin: `${-size * 0.2}px ${-size * 0.25}px` }} aria-hidden>
      {layers!.map(({ d, fill, line }, i) => (
        <path key={i} d={d} fill={fill ? colors[fill[0]] : 'none'} fillOpacity={fill?.[1]} stroke={line ? colors[line] : 'none'} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  )
}

/** What a type of box looks like: the symbol it is drawn as, or its icon. */
export const TypeIcon = memo(function TypeIcon({ type, size = 14 }: { type: string; size?: number }) {
  const symbol = symbolOf(type)
  if (!symbol) return <Drawn name={lookOf(type)?.icon ?? 'box'} size={size} />
  if (symbol.layers) return <Picture symbol={symbol} size={size} />
  const { w, h, body, lines, solid, letters = [] } = symbol
  // What tells a box from another one; the names of terminals are too small to read here.
  const word = letters.length === 1 ? letters[0]! : null
  return (
    <svg width={size * 1.5} height={size} viewBox={`-1 -1 ${w + 2} ${h + 2}`} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" aria-hidden>
      {[body, lines].map((d, i) => d && <path key={i} d={d} vectorEffect="non-scaling-stroke" />)}
      {solid && <path d={solid} fill="currentColor" stroke="none" />}
      {word && (
        <text x={word[0]} y={word[1]} fontSize={Math.min(22, 62 / word[2].length)} fontWeight={600} textAnchor="middle" dominantBaseline="central" fill="currentColor" stroke="none">
          {word[2]}
        </text>
      )}
    </svg>
  )
})
