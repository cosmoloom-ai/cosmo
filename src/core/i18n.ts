import fs from 'node:fs'
import path from 'node:path'
import * as home from './home'
import { fill, type FillValues } from '../shared/fill'
import { resourceText } from './resources_dir'
import { readPreferredLanguage } from './util/plist_language'

/** The languages Cosmo has: code and own name. Each is a file in `resources/locales/core` (and one per other part of the app). */
export const LOCALES: readonly (readonly [code: string, name: string])[] = [
  ['en', 'English'],
  ['tr', 'Türkçe']
]

/** The setting that follows the system's language. */
export const SYSTEM = 'system'

export type Table = Record<string, string>

let current = 'en'
let fromSystem: string | null = null
const tables = new Map<string, Table>()

/** The strings of one part of the app (`core`, `app`…) in one language, read once. */
export function table(part: string, code: string): Table {
  const name = `locales/${part}/${code}.json`
  let found = tables.get(name)
  if (!found) tables.set(name, (found = JSON.parse(resourceText(name)) as Table))
  return found
}

const known = (code: string): boolean => LOCALES.some(([c]) => c === code)

/** The language a setting means: a known code, or for `system` the system's language if Cosmo has it, else English. */
export function resolve(setting: string, system: string | null): string {
  const s = setting.trim().toLowerCase()
  if (s !== SYSTEM) return known(s) ? s : 'en'
  const lang = (system ?? '').split(/[-_.]/)[0]!.toLowerCase()
  return known(lang) ? lang : 'en'
}

/** What the window system says the user's language is (the app knows it better than this module can). */
export function setSystemLocale(locale: string | null): void {
  fromSystem = locale
}

/** The system's language (`tr-TR`), if it can be read. */
export function systemLocale(): string | null {
  if (fromSystem) return fromSystem
  const env = ['LANGUAGE', 'LC_ALL', 'LC_MESSAGES', 'LANG'].map((k) => process.env[k]?.split(':')[0]).find((v) => v && v !== 'C' && v !== 'POSIX')
  if (process.platform === 'darwin') {
    try {
      const found = readPreferredLanguage(fs.readFileSync(path.join(home.dir(), 'Library/Preferences/.GlobalPreferences.plist')))
      if (found) return found
    } catch {
      // No preferences: what the terminal says.
    }
  }
  if (process.platform === 'win32') return Intl.DateTimeFormat().resolvedOptions().locale
  return env ?? null
}

/** Use a language setting (a code or `system`). */
export function setLocale(setting: string): void {
  current = resolve(setting, setting.trim().toLowerCase() === SYSTEM ? systemLocale() : null)
}

export const locale = (): string => current

/** The text of `key` in `part`, in the current language, else in English; null when the part does not have it. */
export function lookup(part: string, key: string): string | null {
  return table(part, current)[key] ?? table(part, 'en')[key] ?? null
}

/** The text of a key; an unknown key gives itself. */
export const t = (key: string): string => lookup('core', key) ?? key

/** The text of a key with its `{name}` placeholders filled in. */
export const tf = (key: string, values: FillValues): string => fill(t(key), values)

interface Reasons {
  exact: Table
  /** Those with something filled in, the longest first: it says most about what it fits. */
  filled: { shape: RegExp; text: string }[]
}
const reasons = new Map<string, Reasons>()

/** `resources/reasons/<code>.json`: the English reasons of errors (`{0}`: what is filled in) and what they are in this language. */
function reasonsIn(code: string): Reasons {
  let found = reasons.get(code)
  if (!found) {
    const all = Object.entries(JSON.parse(resourceText(`reasons/${code}.json`)) as Table)
    const filled = all.filter(([english]) => /\{\d\}/.test(english)).sort(([a], [b]) => b.length - a.length).map(([english, text]) => ({
      // The last one can be a reason of its own, of several lines.
      shape: new RegExp(`^${english.split(/(\{\d\})/).map((part) => (/^\{\d\}$/.test(part) ? `(?<_${part[1]}>.+?)` : part.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'))).join('')}$`, 's'), text
    }))
    reasons.set(code, (found = { exact: Object.fromEntries(all), filled }))
  }
  return found
}

/** An error's reason in the user's language, where Cosmo wrote it. Agents, the log and the `cosmo` command read the English; git and others keep their own words. */
export function reasonText(english: string): string {
  if (current === 'en') return english
  const { exact, filled } = reasonsIn(current)
  if (exact[english]) return exact[english]
  for (const { shape, text } of filled) {
    const groups = shape.exec(english)?.groups
    if (groups) return text.replace(/\{(\d)\}/g, (_, n: string) => reasonText(groups[`_${n}`]!))
  }
  return english
}
