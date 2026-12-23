import type { CSSProperties, ReactNode } from 'react'
import type { AgentKind } from '../../core/providers'
import { agentName } from '../lib/agent_names'
import { AGENT_LOGOS, CREW_COLORS, CREW_ICONS, logoUrl } from './badges'
import { cx } from './cx'
import { Icon, type IconName } from './icon'
import styles from './status.module.css'

/** Where an agent stands. `unseen`: it finished and nobody has looked yet. */
export type Status = 'working' | 'waiting' | 'done' | 'unseen' | 'idle' | 'error'

const SYMBOLS: Record<Status, [icon: IconName, color: string]> = {
  working: ['loader-circle', 'var(--run)'], waiting: ['circle-question-mark', 'var(--wait)'], done: ['circle-check', 'var(--done)'],
  unseen: ['bell-dot', 'var(--done)'], idle: ['circle-dashed', 'var(--idle)'], error: ['circle-x', 'var(--err)']
}

/** A status by shape and colour; `symbols` draws icons instead (Settings, for those who tell colours apart badly). */
export function StatusDot({ status, symbols, label }: { status: Status; symbols?: boolean; label?: string }) {
  if (symbols) return <Icon name={SYMBOLS[status][0]} color={SYMBOLS[status][1]} size={14} />
  return <span className={styles.dot} data-status={status} role={label ? 'img' : undefined} aria-label={label} />
}

/** Three dots that move while something works. */
export const WorkingDots = () => <span className={styles.dots} aria-hidden><i /><i /><i /></span>
export const Busy = ({ children }: { children: ReactNode }) => <span role="status" className={styles.busy}><WorkingDots /><span className="cut">{children}</span></span>

/** An agent's logo or a place's icon on a tile, with a status at its corner. */
export const Avatar = ({ size = 32, status, children }: { size?: number; status?: Status; children: ReactNode }) => (
  <span className={styles.avatar} style={{ width: size, height: size, borderRadius: size >= 32 ? 10 : 8 }}>{children}{status && <StatusDot status={status} />}</span>
)

/** A number that stays the same for the same text, to pick a colour with. */
const pick = (text: string, choices: number): number => [...text].reduce((hash, letter) => (Math.imul(hash, 31) + letter.codePointAt(0)!) >>> 0, 7) % choices

/** `OpenCode` → OC, `Kimi Code` → KC, `aider` → AI. */
function monogram(name: string): string {
  const capitals = name.match(/[A-Z]/g) ?? []
  if (capitals.length >= 2) return capitals.slice(0, 2).join('')
  const words = name.split(/\s+/).filter(Boolean)
  return (words.length >= 2 ? words[0]![0]! + words[1]![0]! : name.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2)).toUpperCase()
}

const TILE_COLORS = ['#2b2f35', '#1f2a44', '#5b4bc4', '#2f6f68', '#7a4a2e', '#4a3f6b']

/** An agent's logo by the agent's id; a monogram for agents without one. */
export function AgentGlyph({ agent, name = agentName(agent as AgentKind), size = 18 }: { agent: string; name?: string; size?: number }) {
  const logo = AGENT_LOGOS[agent]
  if (!logo) {
    return <span aria-hidden className={styles.tile} style={{ width: size, height: size, borderRadius: size / 4, fontSize: Math.max(7.5, size / 2), background: TILE_COLORS[pick(agent, TILE_COLORS.length)] }}>{monogram(name)}</span>
  }
  const url = logoUrl(logo.file)
  // One-colour marks take the text's colour, so they read on either theme.
  if (logo.kind === 'mark') return <span className={styles.mask} style={{ width: size, height: size, color: logo.color ?? 'var(--fg)', '--image': `url("${url}")` } as CSSProperties} />
  return <img src={url} alt="" width={size} height={size} style={{ borderRadius: logo.kind === 'picture' ? size / 4 : 0 }} />
}

export interface CrewBadge {
  icon: number
  tone: number
}
export function CrewGlyph({ badge, size = 18 }: { badge: CrewBadge; size?: number }) {
  const color = CREW_COLORS[badge.tone % CREW_COLORS.length]
  return (
    <span className={styles.tile} style={{ width: size, height: size, borderRadius: Math.max(4, size / 4), color, background: `color-mix(in srgb, ${color} 20%, transparent)` }}>
      <Icon name={CREW_ICONS[badge.icon % CREW_ICONS.length]!} size={size * 0.7} />
    </span>
  )
}

const PEOPLE_COLORS = ['#bb4000', '#6d5bd0', '#2f7fd1', '#c2457a', '#b45309']
/** Someone's initials (the author of a commit). */
export function Person({ name, size = 20 }: { name: string; size?: number }) {
  const words = name.split(/[\s._-]+/).filter(Boolean)
  const initials = words.length >= 2 ? words[0]![0]! + words[1]![0]! : name.slice(0, 2)
  return <span className={cx(styles.tile, styles.person)} data-tip={name} style={{ width: size, height: size, fontSize: size * 0.45, background: PEOPLE_COLORS[pick(name, PEOPLE_COLORS.length)] }}>{initials.toUpperCase()}</span>
}

/** Cosmo's mark, in the theme's ink and accent. */
export const Mark = ({ size = 28 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="2.7 2.2 27.6 27.6" fill="none" strokeLinecap="round" strokeWidth="2.4" role="img" aria-label="Cosmo">
    <path d="M25 8.5A12 12 0 1 0 25 23.5" stroke="var(--fg)" />
    <circle cx="16" cy="16" r="2.4" fill="var(--fg)" />
    <path d="M21.6 11.6A7.4 7.4 0 1 0 21.6 20.4M16 16h13" stroke="var(--accent)" />
  </svg>
)
