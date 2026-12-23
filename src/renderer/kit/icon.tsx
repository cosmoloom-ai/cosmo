import { memo } from 'react'
import { ICONS, type IconName } from './icons'

export type { IconName }

/** A Lucide icon in the text's colour. */
export const Icon = memo(function Icon({ name, size = 14, color, className }: { name: IconName; size?: number; color?: string; className?: string }) {
  const Glyph = ICONS[name]
  return <Glyph size={size} color={color ?? 'currentColor'} className={className} aria-hidden />
})
