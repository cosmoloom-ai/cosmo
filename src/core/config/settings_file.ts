import path from 'node:path'
import { logWarn, tryReadJson } from '../store'
import { fields } from '../util/fields'
import { reason } from '../util/paths'

/** How to read each value of a settings file; a reader throws for a value that is not valid. */
export type Readers<T> = { [K in keyof T]: (raw: unknown) => T[K] }

/**
 * Read a settings file forgivingly: a value that is not there or not valid is the default, and each one that is not valid
 * gives a warning. A file that is no JSON object is kept aside, as `readJson` does.
 */
export function lenient<T extends object>(file: string, defaults: T, readers: Readers<T>): { value: T; warnings: string[] } {
  const name = path.basename(file)
  const value = { ...defaults }
  const warnings: string[] = []
  try {
    const raw = tryReadJson(file, fields)
    for (const key of Object.keys(readers) as (keyof T & string)[]) {
      if (raw[key] === undefined) continue
      try {
        value[key] = readers[key](raw[key])
      } catch {
        warnings.push(`${name}: \`${key}\` has an invalid value; the default is used`)
      }
    }
  } catch (e) {
    logWarn(reason(e))
    warnings.push(`${name} could not be read; defaults are used`)
  }
  return { value, warnings }
}

let noted = new Set<string>()

/** Keep warnings for the app to show once. */
export function noteWarnings(warnings: readonly string[]): void {
  for (const warning of warnings) {
    logWarn(warning)
    noted.add(warning)
  }
}

/** The warnings noted since the last call. */
export function takeWarnings(): string[] {
  const all = [...noted]
  noted = new Set()
  return all
}
