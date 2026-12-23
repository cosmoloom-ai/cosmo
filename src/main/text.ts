import { lookup, reasonText } from '../core/i18n'
import { reason } from '../core/util/paths'
import { fill, type FillValues } from '../shared/fill'

/** A text in the user's language, from the window's texts or the core's. */
export function text(key: string, values: FillValues = {}): string {
  return fill(lookup('app', key) ?? lookup('core', key) ?? key, values)
}

/** Why something failed, for the user to read. */
export const why = (error: unknown): string => reasonText(reason(error))
