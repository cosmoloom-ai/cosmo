import { useSyncExternalStore } from 'react'
import { fill, type FillValues } from '../../shared/fill'

export type Locale = 'en' | 'tr'
type Texts = Record<string, string>

const files = import.meta.glob<Texts>('../../../resources/locales/*/*.json', { import: 'default' })
/** The window's own texts come before the core's. */
async function load(locale: Locale): Promise<Texts> {
  const [core, app] = await Promise.all(['core', 'app'].map((part) => files[`../../../resources/locales/${part}/${locale}.json`]!()))
  return { ...core, ...app }
}

let locale: Locale = 'en'
let texts: Texts = {}
let fallback: Texts = {}
const listeners = new Set<() => void>()

export async function setLocale(next: Locale): Promise<void> {
  if (!Object.keys(fallback).length) fallback = await load('en')
  texts = next === 'en' ? fallback : await load(next)
  locale = next
  document.documentElement.lang = next
  for (const listener of listeners) listener()
}

const missing = new Set<string>()
function noText(key: string): string {
  if (!missing.has(key)) console.error(`no text for ${key}`)
  missing.add(key)
  return key
}

/** The text for `key` in the language on screen, with `{name}` filled in. A key without a text shows itself. */
export function t(key: string, values?: FillValues): string {
  const text = texts[key] ?? fallback[key] ?? noText(key)
  return values ? fill(text, values) : text
}

/** The same where there may be none: for what an agent or a plugin names itself. */
export const textOr = (key: string, other: string): string => texts[key] ?? fallback[key] ?? other

/** All texts whose key starts with one of `prefixes`, for a worker, which has no texts of its own. */
export function textsOf(...prefixes: string[]): Texts {
  return Object.fromEntries(Object.entries({ ...fallback, ...texts }).filter(([key]) => prefixes.some((prefix) => key.startsWith(prefix))))
}

/** The English text, for a search that finds things by either name. */
export const inEnglish = (key: string): string => fallback[key] ?? key

/** A text that Cosmo wrote in English (a key starts with `prefix`), in the language on screen; any other as it is. */
export function inTheirWords(prefix: string, english: string): string {
  if (locale === 'en' || !english) return english
  const key = Object.keys(fallback).find((one) => one.startsWith(prefix) && fallback[one] === english)
  return key ? t(key) : english
}

export const currentLocale = (): Locale => locale
/** Draws the component again when the language changes (the window's root uses it). */
export const useLocale = (): Locale => useSyncExternalStore((f) => {
  listeners.add(f)
  return () => listeners.delete(f)
}, currentLocale)

/** How long ago a time (in seconds) was, short: `now`, `5m`, `3h`, `2d`. */
export function ago(seconds: number): string {
  const passed = Math.max(0, Date.now() / 1000 - seconds)
  if (passed < 45) return t('ago.now')
  if (passed < 3600) return t('ago.minutes', { n: Math.max(1, Math.floor(passed / 60)) })
  if (passed < 86_400) return t('ago.hours', { n: Math.floor(passed / 3600) })
  return t('ago.days', { n: Math.floor(passed / 86_400) })
}
