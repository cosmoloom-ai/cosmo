import { compileRegex, escapeRegex, wholeWord } from '../regex'

export interface Options {
  case_sensitive: boolean
  whole_word: boolean
  regex: boolean
  /** Globs of the files to search (`*.rs, src/**`), and of those to leave out. */
  include: string
  exclude: string
}

/** Globs separated by commas or line breaks; a comma inside `{…}` belongs to its glob. */
export function splitGlobs(list: string): string[] {
  const parts = list.match(/(?:\{[^{}\n]*\}|[^,\n])+/g) ?? []
  return parts.map((g) => g.trim()).filter(Boolean)
}

/** `include` and `exclude` as one list, the globs to leave out with a `!`. */
export const globsOf = (o: Pick<Options, 'include' | 'exclude'>): string[] => [
  ...splitGlobs(o.include).map((g) => g.replace(/^#/, '\\#')),
  ...splitGlobs(o.exclude).map((g) => `!${g}`)
]

/** The pattern a search without ripgrep looks for in each line. */
export function pattern(query: string, o: Options): RegExp {
  const source = o.regex ? query : escapeRegex(query)
  return compileRegex(o.whole_word ? wholeWord(source) : source, { ignoreCase: !o.case_sensitive, global: true })
}
