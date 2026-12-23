interface Rule {
  /** Its place in the file: the last rule that matches wins. */
  index: number
  /** `!pattern`: takes a path out again. */
  negated: boolean
  dirOnly: boolean
}

/**
 * The patterns of one `.gitignore` (or a list of globs), matched against paths relative to its folder. Plain names, paths
 * and endings (`node_modules`, `/dist`, `*.log`: nearly all patterns there are) are looked up, only the others are tried
 * one by one.
 */
export class IgnoreRules {
  private readonly names = new Map<string, Rule[]>()
  private readonly paths = new Map<string, Rule[]>()
  private readonly endings = new Map<string, Rule[]>()
  private readonly globs: (Rule & { pattern: RegExp })[] = []
  private count = 0
  /** Some pattern has no `!`: as globs, only what one of them matches is wanted. */
  selective = false

  /** Read a file in gitignore's syntax. A pattern that makes no sense matches nothing, as in git. */
  static parse(text: string): IgnoreRules {
    const rules = new IgnoreRules()
    for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      if (line.startsWith('#')) continue
      try {
        // Trailing blanks do not count, unless escaped.
        rules.add(line.replace(/(\\\s)?\s*$/, '$1'), false)
      } catch {
        // Skipped.
      }
    }
    return rules
  }

  /** Globs as `rg --glob` takes them: gitignore's syntax plus `{a,b}`. Throws for one that makes no sense. */
  static fromGlobs(globs: readonly string[]): IgnoreRules {
    const rules = new IgnoreRules()
    for (const glob of globs) rules.add(glob, true)
    return rules
  }

  /** What the last matching rule says of the path `rel`: true (ignored), false (`!…`), `null` when none matches. */
  match(rel: string, isDir: boolean): boolean | null {
    const name = rel.slice(rel.lastIndexOf('/') + 1)
    let best = later(null, this.names.get(name), isDir)
    if (this.paths.size) best = later(best, this.paths.get(rel), isDir)
    if (this.endings.size) {
      for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) best = later(best, this.endings.get(name.slice(dot)), isDir)
    }
    for (let i = this.globs.length - 1; i >= 0; i--) {
      const glob = this.globs[i]!
      if (best && glob.index < best.index) break
      if ((isDir || !glob.dirOnly) && glob.pattern.test(rel)) return !glob.negated
    }
    return best && !best.negated
  }

  isEmpty(): boolean {
    return this.count === 0
  }

  private add(line: string, braces: boolean): void {
    const parts = /^(!?)(\/?)(.*?)(\/?)$/s.exec(line)!
    let glob = parts[3]!
    if (!glob) return
    if (!parts[1]) this.selective = true
    const rule: Rule = { index: this.count++, negated: parts[1] === '!', dirOnly: parts[4] === '/' }
    // A pattern without a slash holds at any depth.
    const anywhere = !parts[2] && !glob.replace(/^(\*\*\/)+/, '').includes('/')
    if (anywhere) glob = glob.replace(/^(\*\*\/)+/, '')
    const special = braces ? /[*?[\\{]/ : /[*?[\\]/
    if (!special.test(glob)) push(anywhere ? this.names : this.paths, glob, rule)
    else if (anywhere && glob.startsWith('*.') && !special.test(glob.slice(1))) push(this.endings, glob.slice(1), rule)
    else this.globs.push({ ...rule, pattern: new RegExp(`^${anywhere ? '(?:.*/)?' : ''}${globSource(glob, braces)}$`, 'su') })
  }
}

function push(map: Map<string, Rule[]>, key: string, rule: Rule): void {
  const rules = map.get(key)
  if (rules) rules.push(rule)
  else map.set(key, [rule])
}

function later(best: Rule | null, rules: Rule[] | undefined, isDir: boolean): Rule | null {
  if (rules) for (const rule of rules) if ((isDir || !rule.dirOnly) && (!best || rule.index > best.index)) best = rule
  return best
}

const escape = (c: string): string => c.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&')

const GLOB_PART = /\/\*\*$|\/(?:\*\*\/)+|^(?:\*\*\/)+|\*+|\?|\[([!^]?)(\]?(?:\[:\w+:\]|\\.|[^\]\\])*)\]|\\(.)|./gsu

/** A glob as the source of a regular expression: `*`, `?` and `[…]` stay within a path segment, `**` crosses them. */
function globSource(glob: string, braces: boolean): string {
  let out = ''
  let open = 0
  for (const [part, negated, members, escaped] of glob.matchAll(GLOB_PART)) {
    if (members !== undefined) out += `(?!/)[${negated ? '^' : ''}${classSource(members)}]`
    else if (escaped !== undefined) out += escape(escaped)
    else if (part === '/**') out += '/.+'
    else if (part.endsWith('**/')) out += part.startsWith('/') ? '/(?:.*/)?' : '(?:.*/)?'
    else if (part.startsWith('*')) out += '[^/]*'
    else if (part === '?') out += '[^/]'
    else if (part === '[' || part === '\\') throw new Error(`unfinished \`${part}\` in the glob ${glob}`)
    else if (braces && part === '{') [out, open] = [`${out}(?:`, open + 1]
    else if (open && part === '}') [out, open] = [`${out})`, open - 1]
    else if (open && part === ',') out += '|'
    else out += escape(part)
  }
  if (open) throw new Error(`unclosed \`{\` in the glob ${glob}`)
  return out
}

const POSIX: Record<string, string> = {
  alnum: '0-9A-Za-z',
  alpha: 'A-Za-z',
  blank: ' \\t',
  cntrl: '\\x00-\\x1F\\x7F',
  digit: '0-9',
  graph: '!-~',
  lower: 'a-z',
  print: ' -~',
  punct: '!-\\/:-@\\[-`\\{-~',
  space: '\\s',
  upper: 'A-Z',
  xdigit: '0-9A-Fa-f'
}

/** The inside of a `[…]`; ranges stay as they are. */
const classSource = (members: string): string =>
  members.replace(/\[:(\w+):\]|\\(.)|\]/gsu, (_, posix: string | undefined, escaped = ']') =>
    posix === undefined ? escaped.replace(/[\\\]^-]/, '\\$&') : (POSIX[posix] ?? '')
  )
