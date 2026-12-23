import { fields, oneOf, optNum, optStr } from '../util/fields'

/** `local`: a linked folder. */
export type SourceKind = 'local' | 'github'

/** Where an installed plugin came from, as the registry stores it. */
export interface Source {
  kind: SourceKind
  owner: string | null
  repo: string | null
  subdir: string | null
  /** The branch, tag or commit asked for at install; updates fetch it again. */
  requested_ref: string | null
  resolved_commit: string | null
  /** The installation's checkout. */
  managed_path: string | null
  installed_unix_ms: number | null
}

/** GitHub shorthand: `owner/repo[/folder…]`. */
export interface GithubSource {
  owner: string
  repo: string
  subdir: string | null
}

const LOCAL: Source = { kind: 'local', owner: null, repo: null, subdir: null, requested_ref: null, resolved_commit: null, managed_path: null, installed_unix_ms: null }

export const Source = {
  local: (): Source => ({ ...LOCAL }),

  from(raw: unknown): Source {
    const f = fields(raw)
    return {
      ...f,
      kind: oneOf(f.kind, ['local', 'github'], 'local'),
      owner: optStr(f.owner),
      repo: optStr(f.repo),
      subdir: optStr(f.subdir),
      requested_ref: optStr(f.requested_ref),
      resolved_commit: optStr(f.resolved_commit),
      managed_path: optStr(f.managed_path),
      installed_unix_ms: optNum(f.installed_unix_ms),
    }
  },

  /** Without what is not known. */
  toJson: (source: Source): Record<string, unknown> => Object.fromEntries(Object.entries(source).filter(([, value]) => value !== null)),

  github: ({ owner, repo, subdir }: Source): GithubSource | null => (owner && repo ? { owner, repo, subdir } : null),

  /** `owner/repo[/folder]@ref`: the ref asked for, else the start of the commit. */
  githubLabel(source: Source): string | null {
    const github = Source.github(source)
    const at = source.requested_ref || source.resolved_commit?.slice(0, 7)
    return github && `${GithubSource.display(github)}${at ? `@${at}` : ''}`
  },
}

/** An owner's or repository's name GitHub could have. */
const isGithubName = (part: string): boolean => /^[A-Za-z0-9._-]+$/.test(part) && part !== '.' && part !== '..'

export const GithubSource = {
  parse(value: string): GithubSource {
    const spec = value.trim().replace(/\/+$/, '')
    if (spec.includes(':')) throw new Error('install takes GitHub shorthand only: owner/repo[/folder]')
    const [owner, repo, ...folder] = spec.split('/')
    if (!owner || !repo) throw new Error('usage: cosmo plugin install [--ref REF] [--yes] <owner>/<repo>[/folder...]')
    if (!isGithubName(owner)) throw new Error(`\`${owner}\` is not a GitHub owner name`)
    if (!isGithubName(repo)) throw new Error(`\`${repo}\` is not a GitHub repository name`)
    const bad = folder.find((part) => !part || part === '.' || part === '..' || /[\\\0]/.test(part))
    if (bad !== undefined) throw new Error(`\`${bad}\` can't be part of the plugin's folder`)
    return { owner, repo, subdir: folder.length ? folder.join('/') : null }
  },

  display: ({ owner, repo, subdir }: GithubSource): string => [owner, repo, ...(subdir ? [subdir] : [])].join('/'),

  /** Whether the shorthand names where a plugin came from (GitHub does not tell capitals of owner and repository apart). */
  names(github: GithubSource, source: Source): boolean {
    const same = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase()
    return source.kind === 'github' && same(source.owner, github.owner) && same(source.repo, github.repo) && source.subdir === github.subdir
  },
}
