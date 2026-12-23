import type { EolPref } from './files/text'
import { SharedSettings } from './shared_settings'
import { bool, fields, oneOf, str, strs } from './util/fields'
import { comparable } from './util/paths'

/** The code editor's settings (Settings › General › Editor), kept in `editor.json` in Cosmo's settings folder. */

export { format, formatterArgv, tokenize } from './editor_settings/formatter'
export { type Blame, blameLine } from './editor_settings/blame'

/** The files a formatter is run on when the project names none: the web and config formats such programs handle. */
export const DEFAULT_INCLUDE = '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,json,css,scss,less,html,md,yaml,yml}'

/** A project's formatter. */
export interface Formatter {
  command: string
  /** Globs of the files it formats. */
  include: string[]
}

export interface EditorSettings {
  word_wrap: boolean
  insert_final_newline: boolean
  eol: EolPref
  format_on_save: boolean
  inline_blame: boolean
  /** By project folder (`projectKey`). */
  formatters: Record<string, Formatter>
}

const EOLS: EolPref[] = ['auto', 'lf', 'crlf']
const flag = (raw: unknown): boolean => bool(raw)

function readFormatter(raw: unknown): Formatter {
  const { command, include } = fields(raw)
  return { command: str(command), include: strs(include) }
}

const settings = new SharedSettings<EditorSettings>(
  'editor.json',
  () => ({ word_wrap: true, insert_final_newline: false, eol: 'auto', format_on_save: false, inline_blame: false, formatters: {} }),
  {
    word_wrap: flag,
    insert_final_newline: flag,
    eol: (raw) => oneOf(raw, EOLS),
    format_on_save: flag,
    inline_blame: flag,
    formatters: (raw) => Object.fromEntries(Object.entries(fields(raw)).map(([key, f]) => [key, readFormatter(f)]))
  }
)

/** The current settings: the same object until they change. */
export const get = (): Readonly<EditorSettings> => settings.get()

export const { onChange } = settings

/** Change and save the settings; throws when they cannot be saved (they hold until Cosmo quits, then). */
export const update = (change: (settings: EditorSettings) => void): void => settings.update(change)

/** The key of a project folder in `EditorSettings.formatters`. */
export const projectKey = (root: string): string => comparable(root)

export const EditorSettings = {
  /** The project's formatter, when it has one. */
  formatter(s: EditorSettings, root: string): Formatter | null {
    const found = s.formatters[projectKey(root)]
    return found?.command.trim() ? found : null
  }
}
