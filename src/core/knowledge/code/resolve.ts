import path from 'node:path'
import type { LanguageId } from './languages'

/** Which file of the project an import means. */
export class Resolver {
  /** Files by their name without its ending, the shortest path first. */
  private readonly byStem = new Map<string, string[]>()

  constructor(private readonly files: ReadonlySet<string>) {
    for (const file of [...files].sort((a, b) => a.length - b.length)) {
      const stem = stemOf(file)
      const same = this.byStem.get(stem)
      if (same) same.push(file)
      else this.byStem.set(stem, [file])
    }
  }

  /** Null: not one of this project's files, or not to be told which. A folder (a Go package) ends in `/`. */
  resolve(from: string, spec: string, language: LanguageId): string | null {
    const dir = path.posix.dirname(from)
    switch (language) {
      case 'js':
        return this.script(dir, spec.replace(/[?#].*$/, ''))
      case 'python': {
        const [, dots = '', rest = ''] = /^(\.*)(.*)$/.exec(spec)!
        const module = rest.replaceAll('.', '/')
        if (!dots) return this.first([`${module}.py`, `${module}/__init__.py`]) ?? this.bySuffix(module, ['.py'], module.includes('/') ? 1 : 2)
        const base = path.posix.join(dir, '../'.repeat(dots.length - 1), module)
        return this.first([`${base}.py`, `${base}/__init__.py`])
      }
      case 'go': {
        const last = spec.split('/').at(-1)!
        for (const file of this.files) if (file.endsWith('.go') && spec.endsWith(path.posix.dirname(file)) && path.posix.basename(path.posix.dirname(file)) === last) return `${path.posix.dirname(file)}/`
        return null
      }
      case 'rust': {
        const parts = spec.split('::').filter((part) => part && part !== 'crate' && part !== 'super')
        if (parts[0] === 'self') {
          const home = /(^|\/)(mod|lib|main)\.rs$/.test(from) ? dir : from.replace(/\.rs$/, '')
          const base = path.posix.join(home, ...parts.slice(1))
          return this.first([`${base}.rs`, `${base}/mod.rs`])
        }
        // The last parts name things in a module, so shorter paths are tried too.
        for (let n = parts.length; n > 0; n--) {
          const found = this.bySuffix(parts.slice(0, n).join('/'), ['.rs'], n > 1 ? 1 : 2)
          if (found) return found
        }
        return null
      }
      case 'java':
        return this.bySuffix(spec.replaceAll('.', '/'), ['.java', '.kt'], 1)
      case 'c':
        return this.first([path.posix.join(dir, spec), spec]) ?? this.bySuffix(spec.replace(/\.\w+$/, ''), [path.posix.extname(spec)], 1)
      case 'php':
        return spec.includes('\\') ? this.bySuffix(spec.split('\\').slice(-2).join('/'), ['.php'], 1) : this.first([path.posix.join(dir, spec.replace(/^\//, ''))])
      default:
        return null
    }
  }

  private script(dir: string, spec: string): string | null {
    if (spec.startsWith('.')) return this.scriptAt(path.posix.join(dir, spec))
    // `@/lib/x`, `~/lib/x`, `src/lib/x`: an alias for a folder of the project. A package has no file that ends like this.
    const inside = /^(?:@\/|~\/|#\/?)(.+)$/.exec(spec)?.[1] ?? (spec.includes('/') && !spec.startsWith('@') ? spec : null)
    return inside === null ? null : (this.scriptAt(inside) ?? this.bySuffix(inside.replace(/\.[mc]?[jt]sx?$/, ''), SCRIPTS, 1))
  }

  /** With the endings that may be left out; `./x.js` is written for a file `x.ts`. */
  private scriptAt(base: string): string | null {
    const bare = base.replace(/\.[mc]?jsx?$/, '')
    return this.first([base, ...SCRIPTS.flatMap((end) => (bare === base ? [base + end] : [base + end, bare + end])), ...SCRIPTS.map((end) => `${base}/index${end}`)])
  }

  private first(candidates: string[]): string | null {
    return candidates.find((file) => this.files.has(file)) ?? null
  }

  /** The file whose path ends like this. `most`: with more of them than that it is not clear which. */
  private bySuffix(suffix: string, endings: readonly string[], most: number): string | null {
    const found = (this.byStem.get(suffix.split('/').at(-1)!) ?? []).filter((file) => endings.some((end) => file === suffix + end || file.endsWith(`/${suffix}${end}`)))
    return found.length > 0 && found.length <= most ? found[0]! : null
  }
}

const SCRIPTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.d.ts', '.vue', '.svelte']

const stemOf = (file: string): string => path.posix.basename(file).replace(/\.[^.]*$/, '')

const TEST = /(^|\/)(tests?|__tests__|specs?|testing)\/|[._-](test|spec)\.\w+$|(^|\/)test_[^/]*$|_test\.\w+$|Tests?\.(java|kt|cs|swift|php)$/

/** Whether a file is a test, by where it is and what it is called. */
export const isTest = (file: string): boolean => TEST.test(file)

/** What `lexer.test.ts` and `test_lexer.py` have in common with `lexer.ts`. */
export const subjectOf = (file: string): string => stemOf(file).toLowerCase().replace(/^test_|[._-](test|spec)s?$|tests?$/g, '')
