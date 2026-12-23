/** Name order that knows numbers and not case: `a2` before `a10`; ties fall back to the exact text. */
export function naturalCmp(a: string, b: string): number {
  return order.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
}

const order = new Intl.Collator('en', { numeric: true, sensitivity: 'accent' })

/** End of Line (setting): the system's (`auto`), or always one. */
export type EolPref = 'auto' | 'lf' | 'crlf'
export type Eol = '\n' | '\r\n'

/** The line ending a text has; `null` when it has no line break yet. */
export function detectEol(raw: string): Eol | null {
  const i = raw.indexOf('\n')
  if (i < 0) return null
  return raw[i - 1] === '\r' ? '\r\n' : '\n'
}

/** The ending for a file with no line break yet: the setting, or the system's; shell scripts always get LF. */
export function defaultEol(pref: EolPref, path: string, platform = process.platform): Eol {
  if (pref !== 'auto') return pref === 'lf' ? '\n' : '\r\n'
  const script = /\.(sh|bash|zsh|fish)$|(^|\/)\.(bash|zsh)[^/]*$/.test(path)
  return platform === 'win32' && !script ? '\r\n' : '\n'
}

/** The text to write: `text` as the editor has it, with `eol` line ends and, when asked, a line end after the last line. */
export function textForSave(text: string, eol: Eol, finalNewline: boolean): string {
  let out = text.replaceAll('\r\n', '\n')
  if (finalNewline && out && !out.endsWith('\n')) out += '\n'
  return eol === '\n' ? out : out.replaceAll('\n', eol)
}
