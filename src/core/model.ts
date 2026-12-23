import { t, tf } from './i18n'

/** Seconds since 1970. */
export const now = (): number => Math.floor(Date.now() / 1000)

let made = 0

/** A short id that sorts by time: `<prefix>-<base 36 milliseconds><counter>`. */
export function newId(prefix: string): string {
  const n = made++ % 1296
  return `${prefix}-${Date.now().toString(36)}${n.toString(36).padStart(2, '0')}`
}

/** How long ago, short, in the app's language: "now", "5m", "3h", "2d". */
export function ago(ts: number): string {
  const d = Math.max(0, now() - ts)
  if (d < 45) return t('ago.now')
  if (d < 3600) return tf('ago.minutes', { n: Math.max(1, Math.floor(d / 60)) })
  if (d < 86_400) return tf('ago.hours', { n: Math.floor(d / 3600) })
  return tf('ago.days', { n: Math.floor(d / 86_400) })
}

/** Lower case ASCII letters and digits with single dashes between. */
export function slug(s: string): string {
  return s.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'untitled'
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/

/**
 * A file name (without extension) for a name in any language: like `slug`, but letters and digits of every script stay,
 * so names in Turkish or Japanese do not all become `untitled`. Everything a system refuses in a file name becomes a
 * dash, and Windows device names get a suffix.
 */
export function fileSlug(s: string): string {
  const out = s
    // Turkish İ: lower case would add a combining dot.
    .replaceAll('\u0130', 'i')
    // Accents typed apart belong to the letter before them. Lower case letter by letter: a Greek word's last sigma stays a plain one.
    .replace(/([\p{Alphabetic}\p{N}][\u0300-\u036f]*)|[^\p{Alphabetic}\p{N}]+/gu, (_, kept: string | undefined) => kept?.toLowerCase() ?? '-')
    .replace(/^-|-$/g, '')
  if (!out) return 'untitled'
  return RESERVED.test(out) ? `${out}-note` : out
}
