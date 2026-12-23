/** Where a link is in a line of text, in UTF-16 offsets. */
export interface Span {
  start: number
  end: number
}

/** The characters a link may hold; brackets for Wikipedia, `\` for Windows. */
const RUN = /[\p{L}\p{N}\-._~:/?#@!$&*+,;=%()[\]\\']+/gu
/** Not inside a word: `xhttp://` starts no URL. Something has to follow it. */
const SCHEME =
  /(?<![\p{L}\p{N}])(?:(?:https?|ftp|file|git|ipfs|ipns|gemini|gopher|cursor|vscode):\/\/|(?:mailto|tel|magnet|news):|ssh:(?:\/\/)?)[^/]/iu
/** Of a task or session (`t-…`, `r-…`), standing alone; it has a digit, unlike `t-shirt-sizes`. */
const ID = /(?<![\p{L}\p{N}/\\._-])[tr]-(?=[a-z]*\d)[a-z\d]{6,}(?!\.?[\p{L}\p{N}/\\_-])/gu
const ROOTED = /^(?:\/(?!\/)|\.{1,2}[/\\]|~\/|\$[^/]*\/|[a-z]:[\\/])./i

/** The URLs, path-shaped words and ids in `text`. A path still has to exist to count. */
export function scan(text: string): Span[] {
  const links = [...text.matchAll(RUN)].flatMap((run) => linkIn(run[0], run.index) ?? [])
  const ids = [...text.matchAll(ID)].map((id) => ({ start: id.index, end: id.index + id[0].length }))
  return [...links, ...ids.filter((id) => !links.some((link) => link.start < id.end && id.start < link.end))]
}

export const isUrl = (text: string): boolean => text.search(SCHEME) === 0
export const isId = (text: string): boolean => text.match(ID)?.[0] === text

/** The URL or path in a run of link characters, without the prose around it. */
function linkIn(run: string, offset: number): Span | null {
  const scheme = run.search(SCHEME)
  const from = scheme < 0 ? /^[([']*/.exec(run)![0].length : scheme
  const link = trimmed(run.slice(from))
  return (scheme < 0 ? isPathLike(link) : isUrl(link)) ? { start: offset + from, end: offset + from + link.length } : null
}

/** Without what follows a link in prose: punctuation, and a closing bracket whose opening one is not part of it. */
function trimmed(link: string): string {
  /** How many more closing than opening brackets there are up to `end`. */
  const extra = { ')': count(link, ')') - count(link, '('), ']': count(link, ']') - count(link, '[') }
  let end = link.length
  for (; end > 0; end--) {
    const last = link[end - 1]!
    if (last === '(') extra[')']++
    else if (last === '[') extra[']']++
    else if (last === ')' || last === ']') {
      if (extra[last]-- <= 0) break
    } else if (!".,;!?':#".includes(last)) break
  }
  return link.slice(0, end)
}

const count = (text: string, char: string): number => text.split(char).length - 1

/** Rooted, or a folder and a dotted name (`src/lib.rs`), or a dotted name with a place in it (`main.rs:42`). */
function isPathLike(text: string): boolean {
  if (ROOTED.test(text)) return true
  const { path } = withoutPlace(text)
  const name = path.split(/[/\\]/).at(-1)!
  return /^[\p{L}\p{N}_.]/u.test(path) && /\../.test(name) && (name !== path || path !== text)
}

export interface Place {
  path: string
  line: number | null
  column: number | null
}

const PLACE = /^(.+?)(?:#L(\d+)(?:-L?\d+)?|:(\d+)-\d+|:(\d+)(?::(\d+))?|\((\d+)(?:,(\d+))?\))$/s

/** A path and the place after it: `a.rs:12:4`, `a.rs:3-9` and `a.rs#L3-L9` (the first line), `a.ts(12,5)`. */
export function withoutPlace(text: string): Place {
  const [, path, hash, range, line, column, bracket, bracketColumn] = PLACE.exec(text) ?? []
  // `C:7` is a drive.
  if (!path || /^[a-z]$/i.test(path)) return { path: text, line: null, column: null }
  const number = (digits: string | undefined): number | null => Number(digits) || null
  return { path, line: number(hash ?? range ?? line ?? bracket), column: number(column ?? bracketColumn) }
}
