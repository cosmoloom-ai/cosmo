import { bothPaths, type DiffLine, parseDiff } from './diff'
import { type ChangedFile, parseFiles } from './changes'
import { linesOf, readBounded, safeRev } from './read'

/** A commit in the graph. */
export interface Commit {
  hash: string
  parents: string[]
  author: string
  /** Unix seconds. */
  time: number
  subject: string
  /** Branches and tags at it, as `git log` names them. */
  refs: string
  /** The column of its dot. */
  lane: number
  /** Columns with a line below this row. */
  through: number[]
  /** The columns its lines to its parents go to. */
  parent_lanes: number[]
}

/** The commits of every branch and tag, newest first, laid out as a graph. Cosmo's own checkpoints and stashes are no history. */
export async function log(dir: string, limit: number): Promise<Commit[]> {
  const which = ['--exclude=refs/cosmo/*', '--exclude=refs/stash', '--all']
  const out = await readBounded(dir, ['log', ...which, '--topo-order', `-n${limit}`, '--pretty=format:%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s'])
  const commits = linesOf(out).map((line): Commit => {
    const [hash = '', parents = '', author = '', time, refs = '', subject = ''] = line.split('\x1f')
    return { hash, parents: parents.split(' ').filter(Boolean), author, time: Number(time) || 0, refs, subject, lane: 0, through: [], parent_lanes: [] }
  })
  assignLanes(commits)
  return commits
}

/** Give each commit its column: a column holds the hash of the commit its line leads to. */
export function assignLanes(commits: Commit[]): void {
  const lanes: (string | null)[] = []
  const free = (): number => {
    const at = lanes.indexOf(null)
    return at < 0 ? lanes.push(null) - 1 : at
  }
  for (const commit of commits) {
    const waiting = lanes.indexOf(commit.hash)
    commit.lane = waiting < 0 ? free() : waiting
    // The other columns that led here end here.
    for (let i = 0; i < lanes.length; i++) if (lanes[i] === commit.hash) lanes[i] = null
    commit.parent_lanes = commit.parents.map((parent, i) => {
      const present = lanes.indexOf(parent)
      if (present >= 0 && !(i === 0 && present > commit.lane)) return present
      // The first parent goes on in this column, also when another one led to it: branches fold back to the left.
      if (present >= 0) lanes[present] = null
      const lane = i === 0 ? commit.lane : free()
      lanes[lane] = parent
      return lane
    })
    commit.through = lanes.flatMap((hash, i) => (hash === null ? [] : [i]))
    while (lanes.length > 0 && lanes.at(-1) === null) lanes.pop()
  }
}

export interface CommitDetail {
  hash: string
  parents: string[]
  subject: string
  body: string
  author: string
  email: string
  time: number
  /** Against the first parent: a merge lists what it brought in. */
  files: ChangedFile[]
}

/** `git log` of one commit against its first parent, or against nothing. */
const ONE = ['log', '-1', '-m', '--first-parent', '-M']

export async function commitDetail(dir: string, hash: string): Promise<CommitDetail> {
  const out = await readBounded(dir, [...ONE, '--raw', '--numstat', '-z', '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b%x1f', safeRev(hash), '--'])
  const [full = '', parents = '', author = '', email = '', time, subject = '', ...rest] = out.split('\x1f')
  const files = rest.pop() ?? ''
  return { hash: full, parents: parents.split(' ').filter(Boolean), subject, body: rest.join('\x1f').trim(), author, email, time: Number(time) || 0, files: parseFiles(files) }
}

/** The diff of one of a commit's files. */
export async function commitFileDiff(dir: string, hash: string, file: Pick<ChangedFile, 'path' | 'old_path'>): Promise<DiffLine[]> {
  return parseDiff(await readBounded(dir, ['--literal-pathspecs', ...ONE, '-p', '-U3', '--format=', safeRev(hash), '--', ...bothPaths(file)]))
}

/** The hashes of the last `limit` commits of `rev`, to show only its part of the graph. */
export async function reachable(dir: string, rev: string, limit: number): Promise<Set<string>> {
  return new Set(linesOf(await readBounded(dir, ['rev-list', '-n', String(limit), safeRev(rev), '--'])))
}
