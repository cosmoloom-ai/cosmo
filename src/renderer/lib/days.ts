import { currentLocale } from './i18n'

const start = (at: Date): number => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()
/** Days from today to a moment (Unix milliseconds), counted by the calendar. */
const daysTo = (ms: number): number => Math.round((start(new Date(ms)) - start(new Date())) / 86_400_000)

const capital = (text: string): string => text.slice(0, 1).toLocaleUpperCase(currentLocale()) + text.slice(1)

/** The day of a moment as a heading: `Today`, `Yesterday`, `Friday, 18 December`. */
export function dayTitle(ms: number): string {
  const days = daysTo(ms)
  if (Math.abs(days) <= 1) return capital(new Intl.RelativeTimeFormat(currentLocale(), { numeric: 'auto' }).format(days, 'day'))
  return new Intl.DateTimeFormat(currentLocale(), { weekday: 'long', day: 'numeric', month: 'long', ...(new Date(ms).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }).format(ms)
}

/** `09:05`, by the clock of the language. */
export const timeOf = (ms: number): string => new Intl.DateTimeFormat(currentLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms)

/** A moment not far away: `today 14:00`, `tomorrow 09:00`, `Thursday 09:00`, `24 Dec 09:00`. */
export function near(ms: number): string {
  const days = daysTo(ms)
  const day = Math.abs(days) <= 1 ? new Intl.RelativeTimeFormat(currentLocale(), { numeric: 'auto' }).format(days, 'day')
    : new Intl.DateTimeFormat(currentLocale(), days > 0 && days < 7 ? { weekday: 'long' } : { day: 'numeric', month: 'short' }).format(ms)
  return `${day} ${timeOf(ms)}`
}
