import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { highlightCode, tagHighlighter, tags } from '@lezer/highlight'

/** Token classes; `base.css` gives them the theme's colours. The editor uses the same ones. */
export const tokens = tagHighlighter([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.self, tags.bool, tags.null, tags.atom], class: 'tok-keyword' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.labelName, tags.macroName], class: 'tok-function' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], class: 'tok-type' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.character, tags.attributeValue], class: 'tok-string' },
  { tag: [tags.number, tags.color, tags.unit, tags.constant(tags.name)], class: 'tok-number' },
  { tag: [tags.comment, tags.meta], class: 'tok-comment' },
  { tag: [tags.propertyName, tags.attributeName], class: 'tok-property' },
  { tag: [tags.heading, tags.strong], class: 'tok-strong' },
  { tag: tags.emphasis, class: 'tok-emphasis' },
  { tag: [tags.link, tags.url], class: 'tok-link' },
  { tag: tags.inserted, class: 'tok-inserted' },
  { tag: [tags.deleted, tags.invalid], class: 'tok-deleted' }
])

/** A piece of a line with one look. */
export interface Span {
  text: string
  className: string
}
export type Line = readonly Span[]

export const languageOfFile = (path: string): LanguageDescription | null => LanguageDescription.matchFilename(languages, path.split(/[\\/]/).at(-1)!)
export const languageNamed = (name: string): LanguageDescription | null => LanguageDescription.matchLanguageName(languages, name, false) ?? languageOfFile(`x.${name}`)

/** Longer texts are shown plain: colouring them would hold up the window. */
const LONGEST = 200_000
const KEEP = 200
const done = new Map<string, readonly Line[]>()

const plain = (code: string): readonly Line[] => code.split('\n').map((text) => [{ text, className: '' }])

/** The coloured lines if they are known already, so nothing flickers. */
export const highlighted = (code: string, language: string): readonly Line[] | undefined => done.get(`${language}\n${code}`)

/** Colours code by a language's name (`ts`, `python`) or a file's. An unknown language comes back plain. */
export async function highlight(code: string, language: LanguageDescription | null, name = language?.name ?? ''): Promise<readonly Line[]> {
  if (!language || code.length > LONGEST) return plain(code)
  const id = `${name}\n${code}`
  const kept = done.get(id)
  if (kept) return kept
  const { language: parser } = await language.load()
  const lines: Span[][] = [[]]
  highlightCode(code, parser.parser.parse(code), tokens, (text, className) => lines.at(-1)!.push({ text, className }), () => lines.push([]))
  if (done.size >= KEEP) done.delete(done.keys().next().value!)
  done.set(id, lines)
  return lines
}
