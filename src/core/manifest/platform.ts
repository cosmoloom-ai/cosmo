/**
 * The platform the manifest fixes (web, mobile, desktop) and the checks that keep what agents make on it. Agents guess a platform when
 * nobody tells them, and one guess of "mobile" for a web product spreads into every diagram and screen. So every prompt carries `brief`,
 * and what comes back is checked: a mismatch is corrected where it is a field and reported where it is prose. Nothing is refused.
 */

import type { Diagram } from '../diagrams/model'
import { t, tf } from '../i18n'
import type { Device } from '../screens'
import type { Store } from '../store'
import { decodeEntities } from '../util/entities'
import type { Preset } from './catalog'
import { Manifest, load } from './index'

export type Platform = 'web' | 'mobile' | 'desktop'

interface Info {
  /** English, for prompts: the user's language is not the agent's. */
  name: string
  meaning: string
  /** Words that name it, in English and Turkish; with a `*` an ending may follow ("mobil uygulamada"). */
  terms: readonly string[]
}

const PLATFORMS: Record<Platform, Info> = {
  web: {
    name: 'Web',
    meaning: 'a web application used in the browser (desktop and responsive layouts)',
    terms: ['web app*', 'web uygulama*', 'web page*', 'web sayfa*', 'website', 'web site*', 'browser', 'tarayıcı*'],
  },
  mobile: {
    name: 'Mobile',
    meaning: 'a native mobile app on phones and tablets (iOS and Android)',
    terms: ['mobile app*', 'mobil uygulama*', 'mobil cihaz*', 'native app*', 'app store*', 'play store*', 'google play*', 'akıllı telefon*', 'smartphone', 'iphone', 'ios', 'android'],
  },
  desktop: {
    name: 'Desktop',
    meaning: 'a desktop application installed on Windows, macOS or Linux',
    terms: ['desktop app*', 'masaüstü uygulama*'],
  },
}

const ALL: readonly Platform[] = ['web', 'mobile', 'desktop']

export const Platform = {
  all: (): readonly Platform[] => ALL,
  /** The platform a preset chooses; the others (CLI, library, firmware…) have no user interface to put on one. */
  of: (preset: Preset): Platform | null => Platform.fromId(preset),
  fromId: (id: string): Platform | null => ALL.find((p) => p === id.trim().toLowerCase()) ?? null,
  key: (p: Platform): string => `preset.${p}`,
}

/** The workspace's platforms, none without a manifest. */
export const platforms = (store: Store): Platform[] => Manifest.platforms(load(store))

// ---- prompts -----------------------------------------------------------------

/** For prompts when the manifest names no platform. */
export const NO_GUESS = 'Do not assume a platform (web, mobile or desktop) the intent and requirements do not name.'

/** The prompt section that fixes the platform; empty when the manifest names none. */
export function brief(platforms: readonly Platform[]): string {
  const [first, ...others] = platforms
  if (!first) return ''
  const head = `## Target platform\nThe Manifest fixes the platform: ${platforms.map((p) => `**${PLATFORMS[p].name}** — ${PLATFORMS[p].meaning}`).join('; ')}.\n`
  if (others.length) {
    const ids = platforms.map((p) => `"${p}"`).join(', ')
    return `${head}Design for exactly these platforms and say which one each screen, flow and client is for. In diagrams set \`data.platform\` (${ids}) on every \`screen\` and \`client\` node.\n`
  }
  const never = ALL.filter((p) => p !== first).map((p) => PLATFORMS[p].name).join(' or ')
  return `${head}Design, describe and plan everything for ${PLATFORMS[first].name} only: every screen, user flow, diagram, requirement and task. Never call the product a ${never} product and add no steps, screens or clients for another platform unless the requirements name one. In diagrams set \`data.platform\` to "${first}" on every \`screen\` and \`client\` node.\n`
}

// ---- words of another platform -----------------------------------------------

/** For comparing words: both Turkish letters I become i, as capitals (`TARAYICI`, `MOBİL`) do not say which they are; one space between words. */
const plain = (text: string): string => text.replaceAll('İ', 'i').toLowerCase().replaceAll('ı', 'i').replace(/\s+/g, ' ')

const TERMS = ALL.flatMap((platform) =>
  PLATFORMS[platform].terms.map((written) => {
    const term = written.replace('*', '')
    const end = written.endsWith('*') ? '' : 's?(?![\\p{L}\\p{N}_])'
    return { platform, term, pattern: new RegExp(`(?<![\\p{L}\\p{N}_])${plain(term)}${end}`, 'u') }
  })
)

/** Words in `text` that name a platform the manifest did not choose; none when it chose none. */
export function conflicts(text: string, platforms: readonly Platform[]): string[] {
  if (!platforms.length) return []
  const lower = plain(text)
  return TERMS.filter((t) => !platforms.includes(t.platform) && t.pattern.test(lower)).map((t) => t.term)
}

/** The notice for the user when something was changed or needs their eye. */
function warning(changed: number, words: readonly string[], platforms: readonly Platform[]): string | null {
  const platform = platforms.map((p) => t(Platform.key(p))).join(' + ')
  const parts = [
    ...(changed ? [tf('platform.changed', { n: changed, platform })] : []),
    ...(words.length ? [tf('platform.conflict', { words: words.map((w) => `"${w}"`).join(', '), platform })] : []),
  ]
  return parts.join(' ') || null
}

// ---- diagrams ----------------------------------------------------------------

/** What `fitDiagram` did and found. */
export interface Fit {
  /** Nodes without a platform that got the manifest's. */
  filled: number
  /** Nodes marked for another platform that were moved to the manifest's. */
  changed: number
  /** Words in the diagram's text that name another platform. */
  conflicts: string[]
}

export const Fit = {
  warning: (fit: Fit, platforms: readonly Platform[]): string | null => warning(fit.changed, fit.conflicts, platforms),
}

/** The nodes that run on a platform. */
const placed = (d: Diagram): Diagram['nodes'] => d.nodes.filter((n) => n.type === 'screen' || n.type === 'client')

/** A platform named by a diagram's file (`ux/checkout-mobile.cosmo.json`). */
export function fromKey(key: string): Platform | null {
  const name = key.split('/').at(-1)!.split('.')[0]!
  return ALL.find((p) => name.endsWith(`-${p}`)) ?? null
}

/**
 * Gives screens and clients without a platform the manifest's: the one the diagram's file is for (`hint`), or the only one. A platform
 * someone set stays. How many were filled.
 */
export function fillMissing(d: Diagram, platforms: readonly Platform[], hint: Platform | null): number {
  const platform = hint && platforms.includes(hint) ? hint : platforms.length === 1 ? platforms[0]! : null
  const empty = platform ? placed(d).filter((n) => !n.data.platform) : []
  for (const node of empty) node.data.platform = platform
  return empty.length
}

/** Keeps a diagram an agent made on the manifest's platforms. */
export function fitDiagram(d: Diagram, platforms: readonly Platform[], hint: Platform | null): Fit {
  if (!platforms.length) return { filled: 0, changed: 0, conflicts: [] }
  const filled = fillMissing(d, platforms, hint)
  let changed = 0
  for (const { data } of placed(d)) {
    if (!data.platform) continue
    const named = Platform.fromId(data.platform)
    if (named && platforms.includes(named)) continue
    data.platform = nearest(named ?? 'web', platforms)
    changed++
  }
  const texts = [d.title, d.description, ...d.nodes.flatMap((n) => [n.label, n.description, ...(n.data.elements ?? [])]), ...d.edges.map((e) => e.label)]
  return { filled, changed, conflicts: conflicts(texts.filter(Boolean).join('\n'), platforms) }
}

/** The chosen platform most like another: web and desktop both draw a wide window. */
function nearest(p: Platform, platforms: readonly Platform[]): Platform {
  const wide = p === 'mobile' ? undefined : (['web', 'desktop'] as const).find((w) => platforms.includes(w))
  return wide ?? platforms[0]!
}

// ---- screens -----------------------------------------------------------------

/** The device to lay a screen out for: the one asked for when it suits the platforms, else their own. */
export function deviceFor(asked: Device, platforms: readonly Platform[]): Device {
  const wide = platforms.find((p) => p !== 'mobile')
  const suits = asked === 'tablet' || (asked === 'mobile' ? platforms.includes('mobile') : wide !== undefined)
  return !platforms.length || suits ? asked : (wide ?? 'mobile')
}

/** What a page shows, without tags, scripts and styles. */
const visibleText = (html: string): string => decodeEntities(html.replace(/<!--[^]*?(?:-->|$)|<(script|style)\b[^]*?(?:<\/\1[^>]*>|$)|<[^>]*(?:>|$)/gi, ' '))

/** Reports a screen that names another platform or is laid out for one. */
export const checkHtml = (html: string, device: Device, platforms: readonly Platform[]): string | null =>
  warning(deviceFor(device, platforms) === device ? 0 : 1, conflicts(visibleText(html), platforms), platforms)
