import { useEffect, useState } from 'react'
import * as tech from '../../../../core/tech'
import { currentTheme } from '../../../lib/theme'
import { iconPath, loadIcons } from '../paint/icons'
import { logoColor, lookOf } from '../paint/look'

/** A technology's logo in its colour. */
export function Logo({ slug, size = 20 }: { slug: string; size?: number }) {
  const icon = { kind: 'tech', slug, color: '#000000' } as const
  const [, setLoaded] = useState(false)
  const path = iconPath(icon)
  useEffect(() => {
    if (path === undefined) void loadIcons([{ kind: 'tech', slug, color: '' }]).then(() => setLoaded(true))
  }, [path, slug])
  const brand = `#${tech.get(slug)?.[1] ?? '888888'}`
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={logoColor(brand, lookOf(currentTheme()))} aria-hidden>{path && <path d={path.d} />}</svg>
}

/** Logos whose name has every word of `query`, in the order they are listed in. */
export function findLogos(query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return tech.TECH.filter(([slug, title]) => words.every((word) => title.toLowerCase().includes(word) || slug.includes(word))).map(([slug]) => slug)
}
export const logoTitle = (slug: string): string => tech.get(slug)?.[0] ?? slug
