const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 }

/** A path as git writes it in a diff: names with quotes, tabs or control characters are C-quoted. */
function unquote(path: string): string {
  if (!path.startsWith('"')) return path
  const bytes: number[] = []
  const text = Buffer.from(path.slice(1, path.lastIndexOf('"')))
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== 92) {
      bytes.push(text[i]!)
      continue
    }
    const octal = /^[0-7]{3}/.exec(text.toString('latin1', i + 1, i + 4))
    bytes.push(octal ? Number.parseInt(octal[0], 8) : (ESCAPES[String.fromCharCode(text[i + 1] ?? 92)] ?? text[i + 1] ?? 92))
    i += octal ? 3 : 1
  }
  return Buffer.from(bytes).toString()
}

const side = (raw: string, prefix: string): string | null => {
  // A path with a space is followed by a tab in `---` and `+++` lines.
  const path = unquote(raw.replace(/\t$/, ''))
  return path.startsWith(prefix) ? path.slice(prefix.length) : null
}

/** The path of a `diff --git a/x b/x` line whose two sides are the same file. */
function headerPath(rest: string): string | null {
  if (rest.startsWith('"')) return side(/^"(?:[^"\\]|\\.)*"/.exec(rest)?.[0] ?? '', 'a/')
  const path = rest.slice(2, 2 + (rest.length - 5) / 2)
  return rest === `a/${path} b/${path}` ? path : null
}

/** One file of a patch: its lines up to the first hunk say what happened to it. */
export interface PatchFile {
  /** The path after the change, or the one it had when it was deleted. */
  path: string
  start: number
  end: number
}

/** The files of a patch, each with where its text starts and ends in it. */
export function* patchFiles(patch: string): Generator<PatchFile> {
  const marker = 'diff --git '
  let start = patch.startsWith(marker) ? 0 : patch.indexOf(`\n${marker}`) + 1
  if (!patch.startsWith(marker, start)) return
  while (start < patch.length) {
    const next = patch.indexOf(`\n${marker}`, start)
    const end = next < 0 ? patch.length : next + 1
    const path = filePath(patch, start, end)
    if (path !== null) yield { path, start, end }
    start = end
  }
}

function filePath(patch: string, start: number, end: number): string | null {
  let old: string | null = null
  let header: string | null = null
  for (let at = start; at < end; ) {
    const newline = patch.indexOf('\n', at)
    const line = patch.slice(at, newline < 0 ? end : newline).replace(/\r$/, '')
    if (line.startsWith('@@')) break
    if (line.startsWith('diff --git ')) header = headerPath(line.slice(11))
    else if (line.startsWith('rename to ')) return unquote(line.slice(10))
    else if (line.startsWith('--- ')) old = side(line.slice(4), 'a/')
    else if (line.startsWith('+++ ')) return side(line.slice(4), 'b/') ?? old ?? header
    if (newline < 0) break
    at = newline + 1
  }
  return header
}

/** Each file's part of a patch, by path. */
export function splitPatch(patch: string): Map<string, string> {
  const files = new Map<string, string>()
  for (const { path, start, end } of patchFiles(patch)) files.set(path, patch.slice(start, end))
  return files
}
