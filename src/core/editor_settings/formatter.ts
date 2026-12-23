import fsp from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_INCLUDE, type Formatter } from '../editor_settings'
import { IgnoreRules } from '../files/ignore_rules'
import { t } from '../i18n'
import { run } from '../process'

const LIMIT_MS = 15_000

/** Split a command line into words: blanks separate, single and double quotes group, a backslash escapes outside Windows. */
export function tokenize(command: string, platform = process.platform): string[] {
  const escapes = platform !== 'win32'
  const words: string[] = []
  // A part of a word: in quotes, escaped, or plain.
  const part = escapes ? /'([^']*)'|"((?:\\["\\]|[^"])*)"|\\(.?)|([^\s'"\\]+)/suy : /'([^']*)'|"([^"]*)"|([^\s'"]+)/suy
  let at = 0
  let word: string | null = null
  while (at < command.length) {
    part.lastIndex = at
    const found = part.exec(command)
    if (found) {
      const [, single, double, ...plain] = found
      word = (word ?? '') + (single ?? (escapes ? double?.replace(/\\(["\\])/g, '$1') : double) ?? plain.find((p) => p !== undefined) ?? '')
      at = part.lastIndex
    } else {
      if (!/\s/.test(command[at]!)) throw new Error(t('editor.formatter_quote'))
      if (word !== null) words.push(word)
      word = null
      at++
    }
  }
  return word === null ? words : [...words, word]
}

/** The words of a project's formatter command for a file. */
export function formatterArgv(command: string, file: string, rel: string): string[] {
  const words = tokenize(command)
  if (!words[0]) throw new Error(t('editor.formatter_missing'))
  if (words.some((w) => w === '--write' || w === '-w')) throw new Error(t('editor.formatter_write'))
  return words.map((w) => w.replaceAll('${file}', () => file).replaceAll('${relativeFile}', () => rel))
}

/** Whether the formatter's globs cover the file `rel`. */
export function includes(f: Formatter, rel: string): boolean {
  try {
    return IgnoreRules.fromGlobs(f.include.length ? f.include : [DEFAULT_INCLUDE]).match(rel, false) === true
  } catch {
    return false
  }
}

/**
 * Run the formatter on `text`; `null` when it does not cover the file.
 *
 * It must read the text on stdin and print the result. One that rewrites the file on disk instead (`rustfmt ${file}`)
 * prints nothing, and saving that would empty the file. So its result is refused when it is empty and the text is not,
 * and when the file on disk changed while it ran (the file is put back).
 */
export async function format(f: Formatter, root: string, rel: string, text: string): Promise<string | null> {
  if (!includes(f, rel)) return null
  const file = path.join(root, rel)
  const [program, ...args] = formatterArgv(f.command, file, rel)
  const read = (): Promise<Buffer | null> => fsp.readFile(file).catch(() => null)
  const before = await read()
  const [result] = await Promise.allSettled([run(program!, args, { cwd: root, input: text, limit: LIMIT_MS })])
  const after = await read()
  const rewritten = before === null ? after !== null : after === null || !after.equals(before)
  if (rewritten) {
    // In place, so the file keeps its permissions.
    if (before) await fsp.writeFile(file, before)
    throw new Error(t('editor.formatter_write'))
  }
  if (result.status === 'rejected') throw result.reason
  if (!result.value.trim() && text.trim()) throw new Error(t('editor.formatter_write'))
  return result.value
}
