import fs from 'node:fs'
import os from 'node:os'
import { list } from '../files/list'
import { currentBranch, headCommit } from '../git'
import { LOCAL_LIMIT } from '../git_ops'
import { run } from '../process'
import type { Store } from '../store'
import { limiter } from '../util/async'
import { fields, optStr } from '../util/fields'
import type { Part } from './choices'

/**
 * The code as it was when the documents were last held against it. It is kept in a git directory of Cosmo's own, so that it works as well in a
 * folder that is no repository, sees into repositories inside the project, and leaves nothing in the user's.
 */

const CODE = new Set((
  'js jsx mjs cjs ts mts cts tsx py pyi go rs java c h cc hh cpp hpp cxx hxx ino php cs kt kts swift rb dart scala lua gd ex exs vue svelte astro html htm css scss sass less styl xaml ' +
  'cshtml razor erb ejs hbs twig pug heex sql prisma graphql gql proto tf yaml yml sh v sv svh vhd vhdl'
).split(' '))
const NAMED = /(^|\/)(Dockerfile|package\.json)$/
/** Hidden folders, what is built or fetched, tests. */
const ASIDE = /(^|\/)(\.[^/]+|node_modules|target|dist|build|vendor|venv|__pycache__|coverage|tests?|__tests__|specs?|e2e|fixtures|__mocks__)\//i
const TEST_OR_MADE = /[._](test|spec|min|generated)\.[^/]+$|(^|\/)test_[^/]+\.py$|-lock\.ya?ml$/i
/** Documents themselves. */
const DOCUMENT = /^(docs|contracts|diagrams|ux)\/|^(openapi|asyncapi|swagger)[^/]*$/i

/** Whether a file (from the project on) is code that a document can be about. */
export const isCode = (file: string): boolean =>
  (CODE.has(file.slice(file.lastIndexOf('.') + 1).toLowerCase()) || NAMED.test(file)) && !ASIDE.test(file) && !TEST_OR_MADE.test(file) && !DOCUMENT.test(file)

export interface Change {
  /** From the project on; of a file that moved, where it is now. */
  path: string
  how: 'new' | 'deleted' | 'moved' | 'changed'
  /** The hunks, as git writes them. */
  text: string
}

/** The code at one time, and where the repository stood then. */
interface Seen {
  tree: string
  head: string | null
  branch: string | null
}

const AUTHOR = { GIT_AUTHOR_NAME: 'Cosmo', GIT_AUTHOR_EMAIL: 'cosmo@localhost', GIT_COMMITTER_NAME: 'Cosmo', GIT_COMMITTER_EMAIL: 'cosmo@localhost' }
/** Nothing on this computer that git could start is started for it. */
const CONFIG = ['core.quotepath=false', 'core.fsmonitor=false', 'core.autocrlf=false', 'core.safecrlf=false', `core.hooksPath=${os.devNull}`].flatMap((setting) => ['-c', setting])
const refOf = (part: Part): string => `refs/cosmo/${part}`

export class CodeSeen {
  private readonly dir: string
  /** Two would be in each other's way at the index. */
  private readonly inTurn = limiter(1)

  constructor(private readonly root: string, store: Store) {
    // With the worktree data, which git leaves out and no view looks at.
    this.dir = store.path('worktrees/code-seen.git')
  }

  private git(args: string[], input?: string): Promise<string> {
    return run('git', [...CONFIG, ...args], { cwd: this.root, input, limit: LOCAL_LIMIT, env: { ...AUTHOR, GIT_DIR: this.dir, GIT_WORK_TREE: this.root } })
  }

  /** The code as it is now, by the name of its tree: the same name is the same code. */
  now(): Promise<string> {
    return this.inTurn(() => this.take())
  }

  private async take(): Promise<string> {
    if (!fs.existsSync(this.dir)) await run('git', ['init', '--quiet', '--bare', '--template=', this.dir], { cwd: this.root, limit: LOCAL_LIMIT })
    const [entries, known] = await Promise.all([list(this.root), this.git(['ls-files', '-z'])])
    const files = new Set([...entries.flatMap(({ path, dir }) => (!dir && isCode(path) ? [path] : [])), ...known.split('\0').filter(Boolean)])
    // By their names: `git add` would stop at a repository inside this one.
    if (files.size > 0) await this.git(['update-index', '--add', '--remove', '-z', '--stdin'], `${[...files].join('\0')}\0`)
    return (await this.git(['write-tree'])).trim()
  }

  /** What was there when `part` was last up to date; null: never yet. */
  private async seen(part: Part): Promise<Seen | null> {
    const out = await this.git(['log', '-1', '--format=%T%n%B', refOf(part), '--']).catch(() => null)
    if (out === null) return null
    const [tree = '', ...rest] = out.split('\n')
    const at = fields(JSON.parse(rest.join('\n')))
    return { tree, head: optStr(at.head), branch: optStr(at.branch) }
  }

  /** `parts` are up to date with the code of `tree`. */
  async see(parts: readonly Part[], tree: string): Promise<void> {
    const [head, branch] = await Promise.all([headCommit(this.root), currentBranch(this.root)])
    const commit = (await this.git(['commit-tree', tree, '-m', JSON.stringify({ head, branch })])).trim()
    for (const part of parts) await this.git(['update-ref', refOf(part), commit])
    // What no part refers to any more goes once there is much of it.
    await this.git(['gc', '--auto', '--quiet', '--prune=now'])
  }

  async forget(part: Part): Promise<void> {
    if (fs.existsSync(this.dir)) await this.git(['update-ref', '-d', refOf(part)])
  }

  /** The changes of the code between what `part` was last held against and `tree`; null: there is nothing to hold it against. */
  async since(part: Part, tree: string): Promise<{ from: string; changes: Change[] } | null> {
    const seen = await this.seen(part)
    if (!seen || (await this.isElsewhere(seen))) return null
    if (seen.tree === tree) return { from: tree, changes: [] }
    return { from: seen.tree, changes: changesIn(await this.git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M', '-w', '--ignore-blank-lines', seen.tree, tree])) }
  }

  /** The user went to a branch that does not go on from where they were: that is other code with documents of its own, and no change of this one. */
  private async isElsewhere({ head, branch }: Seen): Promise<boolean> {
    if (head === null || branch === null || branch === (await currentBranch(this.root))) return false
    return run('git', ['merge-base', '--is-ancestor', head, 'HEAD'], { cwd: this.root, limit: LOCAL_LIMIT }).then(() => false, () => true)
  }
}

/** The files of a diff, without what is only about git. */
export function changesIn(diff: string): Change[] {
  return diff.split(/^(?=diff --git )/m).flatMap((file) => {
    const at = file.search(/^@@ /m)
    const head = at < 0 ? file : file.slice(0, at)
    const named = (line: RegExp): string | undefined => line.exec(head)?.[1]?.replace(/\t$/, '')
    const path = named(/^\+\+\+ b\/(.+)$/m) ?? named(/^rename to (.+)$/m) ?? named(/^--- a\/(.+)$/m)
    const how = /^new file/m.test(head) ? 'new' : /^deleted file/m.test(head) ? 'deleted' : /^rename to/m.test(head) ? 'moved' : 'changed'
    // Only its rights changed, or it is empty.
    if (path === undefined || (at < 0 && how !== 'moved')) return []
    return [{ path, how, text: at < 0 ? '' : file.slice(at).trimEnd() }]
  })
}
