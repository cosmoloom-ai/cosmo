import { createHash } from 'node:crypto'

const LONGEST = 120
const DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/

/**
 * A folder name for a plugin id: readable, and different for different ids even where file names ignore case. Lower-case letters, digits,
 * `.`, `_` and `-` stay, everything else is written `%XX`; so are a dot at the end and Windows' device names, and a long name ends with a
 * hash of the id.
 */
export function folderName(id: string): string {
  const escaped = [...Buffer.from(id)].map((byte) => (/[a-z0-9._-]/.test(String.fromCharCode(byte)) ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`)).join('')
  const name = escaped.replace(/\.$/, '%2E') || '%plugin'
  const safe = DEVICE.test(name) ? `%${name}` : name
  if (safe.length <= LONGEST) return safe
  const hash = createHash('sha256').update(id).digest('hex').slice(0, 12)
  return `${safe.slice(0, LONGEST - hash.length - 1)}-${hash}`
}
