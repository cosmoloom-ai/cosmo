import type { SyntaxNode } from '@lezer/common'
import { type Grammar, type Language, type LanguageId, languageOf, type SymbolKind } from './languages'

/** Something a file declares. */
export interface CodeSymbol {
  name: string
  kind: SymbolKind
  /** The first and the last line, from 1. */
  line: number
  end: number
  /** The declaration without its content, on one line. */
  signature: string
  /** The class it belongs to; '' for one at the top. */
  parent: string
}

/** What a file says about itself: nothing here needs another file. */
export interface FileFacts {
  symbols: CodeSymbol[]
  /** What it imports, as written there. */
  imports: string[]
  /** The words in it, each once: whole names, and their parts. */
  words: string
}

const SIGNATURE_CHARS = 160
/** A file of generated code would fill every answer. */
const MOST_SYMBOLS = 1500
/** Classes in classes are rare; this only ends what is broken. */
const DEEPEST = 6

export function extract(path: string, text: string): FileFacts {
  const language = languageOf(path)
  if (!language) return { symbols: [], imports: [], words: wordsOf(text) }
  return { symbols: symbolsOf(language, text), imports: importsOf(language.id, text), words: wordsOf(text) }
}

function symbolsOf({ id, grammar }: Language, text: string): CodeSymbol[] {
  if (id === 'markdown') return byLine(text, HEADING)
  return grammar ? fromTree(grammar, text) : byLine(text, DECLARATION)
}

// ---- with a parser ----

function fromTree({ parser, names, into, bodies }: Grammar, text: string): CodeSymbol[] {
  const lineOf = lineFinder(text)
  const found: CodeSymbol[] = []
  // Some parsers count the empty lines after a block to it.
  const lastLineOf = ({ from, to }: SyntaxNode): number => {
    let end = to
    while (end > from + 1 && /\s/.test(text[end - 1]!)) end--
    return lineOf(end - 1)
  }

  const signatureOf = (node: SyntaxNode, from: number): string => {
    const body = bodyOf(node, bodies)
    return oneLine(text.slice(from, body ?? Math.min(node.to, from + SIGNATURE_CHARS * 2)))
  }
  const visit = (parent: SyntaxNode, owner: string, depth: number, start: number | null): void => {
    for (let node = parent.firstChild; node && found.length < MOST_SYMBOLS; node = node.nextSibling) {
      const named = names[node.name]
      // `export …`: its line and its words belong to what it exports.
      const from = start ?? node.from
      if (named) {
        const [kind, ...where] = named
        const name = nameIn(node, where, text)
        if (name) found.push({ name, kind: valueKind(node, kind), line: lineOf(from), end: lastLineOf(node), signature: signatureOf(node, from), parent: owner })
        // Only what a class or a type holds counts; what is inside of a function is its own business.
        if (kind !== 'function' && kind !== 'const' && depth < DEEPEST) {
          for (let inner = node.firstChild; inner; inner = inner.nextSibling) if (into.has(inner.name)) visit(inner, name ?? owner, depth + 1, null)
        }
      } else if (into.has(node.name) && depth < DEEPEST) {
        visit(node, ownerIn(node, text) ?? owner, depth + 1, node.name === 'ExportDeclaration' ? node.from : null)
      } else if (node.name === 'ExpressionStatement') {
        const assigned = /^(?:(?:module\.)?exports\.([\w$]+)|([\w$]+)\.prototype\.([\w$]+))\s*=(?!=)/.exec(text.slice(node.from, node.from + 200))
        if (assigned) found.push({ name: (assigned[1] ?? assigned[3])!, kind: 'function', line: lineOf(node.from), end: lastLineOf(node), signature: oneLine(text.slice(node.from, node.from + SIGNATURE_CHARS).split('{', 1)[0]!), parent: assigned[2] ?? '' })
      }
    }
  }
  visit(parser.parse(text).topNode, '', 0, null)
  return found
}

/** The name of a declaration: in its own children, or one step below (`int *name(…)`). */
function nameIn(node: SyntaxNode, where: readonly string[], text: string): string | null {
  for (const type of where) {
    const child = node.getChild(type)
    if (child) return text.slice(child.from, child.to)
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (!/Declarator$/.test(child.name)) continue
    const name = nameIn(child, where, text)
    if (name) return name
  }
  return null
}

/** The type that `impl … for Type` adds to. */
function ownerIn(node: SyntaxNode, text: string): string | null {
  if (node.name !== 'ImplItem') return null
  const types = node.getChildren('TypeIdentifier')
  const last = types.at(-1) ?? node.getChild('GenericType')?.getChild('TypeIdentifier')
  return last ? text.slice(last.from, last.to) : null
}

/** `const f = () => …` is a function. */
const valueKind = (node: SyntaxNode, kind: SymbolKind): SymbolKind => (kind === 'const' && (node.getChild('ArrowFunction') ?? node.getChild('FunctionExpression')) ? 'function' : kind)

/** Where the content of a declaration begins; null: it has none. */
function bodyOf(node: SyntaxNode, bodies: ReadonlySet<string>): number | null {
  for (let child = node.lastChild; child; child = child.prevSibling) {
    if (bodies.has(child.name)) return child.from
    if (child.name === 'ArrowFunction') return child.getChild('Arrow')?.to ?? null
    if (/^(FunctionExpression|StructType|InterfaceType|ClassExpression)$/.test(child.name)) return bodyOf(child, bodies)
  }
  return null
}

function lineFinder(text: string): (at: number) => number {
  const starts = [0]
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) starts.push(at + 1)
  return (at) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (starts[middle]! <= at) low = middle
      else high = middle - 1
    }
    return low + 1
  }
}

function oneLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim().replace(/\s*[={:]$/, '')
  return line.length > SIGNATURE_CHARS ? `${line.slice(0, SIGNATURE_CHARS)}…` : line
}

// ---- line by line ----

type LineRule = (line: string) => [name: string, kind: SymbolKind] | null

const HEADING: LineRule = (line) => {
  const [, name] = /^#{1,4}\s+(.+?)\s*#*$/.exec(line) ?? []
  return name ? [name, 'heading'] : null
}

const FUNCTION = /^\s*(?:(?:export|default|public|private|protected|internal|static|override|async|virtual|abstract|suspend|open|final|local|partial|inline|@\w+)\s+)*(?:def|func|fun|function|fn|defp|defmacro)\s+(?:self\.)?([\w.:]+[?!]?)/
const TYPE = /^\s*(?:(?:export|default|public|private|protected|internal|static|abstract|sealed|final|open|data|partial|case|readonly|@\w+)\s+)*(class|struct|interface|enum|protocol|extension|trait|object|module|record|mixin|actor|defmodule|class_name)\s+([\w.]+)/
/** `public async Task<int> Name(` of C# and Dart: a type, a name, and no sentence that only looks like it. */
const METHOD = /^\s*(?:(?:public|private|protected|internal|static|override|async|virtual|abstract|sealed)\s+)+[\w<>[\],.?\s]+?\s+(\w+)\s*\(/

const DECLARATION: LineRule = (line) => {
  const type = TYPE.exec(line)
  if (type) return [type[2]!, /^(class|struct|object|record|actor|defmodule|module|class_name)$/.test(type[1]!) ? 'class' : 'type']
  const name = (FUNCTION.exec(line) ?? METHOD.exec(line))?.[1]
  return name ? [name, 'function'] : null
}

/** Each ends where the next one begins. */
function byLine(text: string, rule: LineRule): CodeSymbol[] {
  const lines = text.split('\n')
  const found: CodeSymbol[] = []
  let fenced = false
  for (const [i, line] of lines.entries()) {
    if (rule === HEADING && /^\s*(```|~~~)/.test(line)) fenced = !fenced
    const named = fenced || line.length > 500 ? null : rule(line)
    if (!named || found.length >= MOST_SYMBOLS) continue
    const last = found.at(-1)
    if (last) last.end = i
    found.push({ name: named[0], kind: named[1], line: i + 1, end: lines.length, signature: oneLine(line.split('{', 1)[0]!), parent: '' })
  }
  return found
}

// ---- imports ----

const all = (text: string, pattern: RegExp): string[] => Array.from(text.matchAll(pattern), (match) => match[1]!)

const IMPORTS: Partial<Record<LanguageId, (text: string) => string[]>> = {
  js: (text) => [...all(text, /(?:^|[;\n])\s*(?:import|export)\b[^'"`;]*?['"]([^'"\n]+)['"]/g), ...all(text, /\b(?:require|import)\(\s*['"]([^'"\n]+)['"]\s*\)/g)],
  python: (text) => [
    ...Array.from(text.matchAll(/^[ \t]*from[ \t]+([.\w]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]+)/gm), ([, module, names]) =>
      // `from . import x`: x may be a file.
      [module!, ...names!.replace(/[()\n]/g, ' ').split(',').map((name) => name.trim().split(/\s/, 1)[0]!).filter((name) => /^\w+$/.test(name)).map((name) => (module!.endsWith('.') ? module! + name : `${module}.${name}`))]).flat(),
    ...all(text, /^[ \t]*import[ \t]+([\w., \t]+)/gm).flatMap((list) => list.split(',').map((name) => name.trim().split(/\s/, 1)[0]!))
  ],
  go: (text) => [...all(text, /^import\s+(?:[\w.]+\s+)?"([^"]+)"/gm), ...all(text, /^import\s*\(([^)]*)\)/gm).flatMap((list) => all(list, /"([^"]+)"/g))],
  rust: (text) => [...all(text, /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/gm).map((name) => `self::${name}`), ...all(text, /^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+([\w:]+)/gm)],
  java: (text) => all(text, /^\s*import\s+(?:static\s+)?([\w.]+)/gm),
  c: (text) => all(text, /^\s*#\s*(?:include|import)\s*"([^"]+)"/gm),
  php: (text) => [...all(text, /\b(?:require|include)(?:_once)?\s*\(?[^'";]*['"]([^'"]+)['"]/g), ...all(text, /^\s*use\s+([\w\\]+)/gm)]
}

const importsOf = (id: LanguageId, text: string): string[] => [...new Set(IMPORTS[id]?.(text) ?? [])].filter(Boolean)

// ---- words ----

/** `parseHTMLFile_v2` → parse, html, file, v2. */
export const partsOf = (name: string): string[] => name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_\-.$/]+/).filter(Boolean).map((part) => part.toLowerCase())

function wordsOf(text: string): string {
  const words = new Set<string>()
  for (const [word] of text.matchAll(/[\p{L}_$][\p{L}\p{N}_$]{1,60}/gu)) {
    if (words.has(word)) continue
    words.add(word)
    const parts = partsOf(word)
    if (parts.length > 1) for (const part of parts) if (part.length > 1) words.add(part)
  }
  return [...words].join(' ')
}
