import { currentLocale } from './i18n'

/** `1.2M`, in the words of the window's language. */
export const compact = (n: number): string => new Intl.NumberFormat(currentLocale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n)
export const whole = (n: number): string => new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: 0 }).format(n)
/** `1.25`, always with this many digits after the point when `digits` says so. */
export const decimal = (n: number, digits?: number): string => new Intl.NumberFormat(currentLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits ?? 2 }).format(n)
export const percent = (part: number): string => new Intl.NumberFormat(currentLocale(), { style: 'percent', maximumFractionDigits: 0 }).format(part)
export const dollars = (usd: number): string => new Intl.NumberFormat(currentLocale(), { style: 'currency', currency: 'USD', maximumFractionDigits: usd >= 100 ? 0 : 2 }).format(usd)
/** `12 May`. */
export const day = (date: Date): string => new Intl.DateTimeFormat(currentLocale(), { day: 'numeric', month: 'short' }).format(date)
/** A moment that is near: the time alone for today, else with its weekday. */
export const moment = (seconds: number): string => {
  const at = new Date(seconds * 1000)
  const today = at.toDateString() === new Date().toDateString()
  return new Intl.DateTimeFormat(currentLocale(), { ...(!today && { weekday: 'short' }), hour: 'numeric', minute: '2-digit' }).format(at)
}
/** `412 MB`, `2.3 GB`. */
export function bytes(n: number): string {
  const [unit, size] = n < 1e6 ? ['kilobyte', 1e3] : n < 1e9 ? ['megabyte', 1e6] : ['gigabyte', 1e9]
  return new Intl.NumberFormat(currentLocale(), { style: 'unit', unit: unit as string, unitDisplay: 'short', maximumFractionDigits: n < 1e9 ? 0 : 1 }).format(Math.max(n / (size as number), n > 0 ? 1 : 0))
}
