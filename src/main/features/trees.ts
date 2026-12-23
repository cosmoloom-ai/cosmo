import { sizeAt } from '../../core/cleanup/evidence'
import { userAsked } from '../../core/git'
import { attribute, listeners } from '../../core/ports'
import * as sparse from '../../core/sparse'
import { inside } from '../../core/util/paths'
import { load } from '../../core/worktree_meta'
import * as create from '../../core/worktree_create'
import { list } from '../../core/worktrees'
import type { FactsOfTrees, ReadName, SparsePreset, SparseState, TreeFacts } from '../../shared/trees'
import type { App } from '../app'
import { stream } from '../ipc/live'

/** Servers start and stop on their own: they are asked for again this often, only while somebody looks. */
const PORTS_MS = 5000
/** A size stays true enough for this long. */
const SIZE_MS = 60_000

/** What the window of the worktrees shows beside the list: how large each is, what listens in it, and which folders it has. */
export const treesFeature = (app: App) => {
  const sizes = new Map<string, { bytes: number; at: number }>()
  const of = ({ id, name, directories }: SparsePreset): SparsePreset => ({ id, name, directories })

  return {
    call: {
      /** What a name for a new worktree means as it is typed: its branch or its pull request, and the emoji a `:code` could be. */
      readName: (name: string): ReadName => {
        const typing = create.typingShortcode(name)
        return { pull: create.parsePrRef(name), branch: name.trim() ? create.branchFromName(create.expandShortcodes(name)) : '', emoji: typing !== null && typing.length > 1 ? create.shortcodeMatches(typing, 6) : [] }
      },
      /** Somebody opens the list, or comes back to it. */
      lookAgain: (root: string): void => app.git.trees.again(root),
      sparse: async (root: string, folder: string): Promise<SparseState> => ({ current: await userAsked(() => sparse.current(folder)), presets: sparse.list(app.workspaces.get(root).root).map(of) }),
      /** Checks out only these folders, one a line; empty: everything. */
      setSparse: async (root: string, folder: string, folders: string): Promise<void> => {
        await userAsked(() => (folders.trim() ? sparse.apply(folder, sparse.readDirectories(folders)) : sparse.disable(folder)))
        sizes.delete(folder)
        app.git.trees.changed(root)
      },
      savePreset: (root: string, id: string | null, name: string, folders: string): SparsePreset => of(sparse.save(app.workspaces.get(root).root, id, name, folders)),
      deletePreset: (root: string, id: string): void => sparse.delete_(app.workspaces.get(root).root, id)
    },
    live: {
      /** Sizes are counted one checkout after the other, those that were not known first. */
      facts: stream<string, FactsOfTrees, never>((root, send) => {
        let facts: FactsOfTrees = {}
        let closed = false
        const tell = (change: (path: string) => Partial<TreeFacts>): void => {
          facts = Object.fromEntries(Object.entries(facts).map(([path, fact]) => [path, { ...fact, ...change(path) }]))
          if (!closed) send({ set: facts })
        }
        const paths = async (): Promise<string[]> => (await list(root).catch(() => [])).filter(({ prunable }) => !prunable).map(({ path }) => path)

        let counting = false
        const count = async (): Promise<void> => {
          if (counting) return
          counting = true
          for (;;) {
            const next = Object.keys(facts).find((path) => performance.now() - (sizes.get(path)?.at ?? -Infinity) > SIZE_MS)
            if (closed || next === undefined) break
            const bytes = await sizeAt(next).catch(() => 0)
            sizes.set(next, { bytes, at: performance.now() })
            tell((path) => (path === next ? { size: bytes } : {}))
          }
          counting = false
        }
        const look = async (): Promise<void> => {
          const meta = load(app.workspaces.get(root).ws.store)
          const runs = app.sessions.of(root).runs()
          const all = await paths()
          facts = Object.fromEntries(all.map((path) => {
            const last = runs.filter(({ cwd }) => inside(cwd || root, path) && (path !== root || !cwd || cwd === root)).map(({ started, ended }) => ended ?? started)
            return [path, { size: sizes.get(path)?.bytes ?? null, ports: facts[path]?.ports ?? [], used: Math.max(meta.get(path).focused_at, ...last) }]
          }))
          if (closed) return
          send({ set: facts })
          void count()
        }
        const ports = async (): Promise<void> => {
          // Cosmo itself may have been started with the folder.
          const others = (await listeners().catch(() => [])).filter(({ pid }) => pid !== process.pid)
          const found = attribute(others, Object.keys(facts))
          tell((path) => ({ ports: [...new Set(found.filter(({ owner }) => owner === path).map(({ port }) => port))].toSorted((a, b) => a - b) }))
        }
        const again = (): void => void look().catch(() => {})
        void look().then(ports, () => {})
        const stop = app.git.trees.follow(root, again)
        const clock = setInterval(() => app.sessions.inFront && void ports(), PORTS_MS)
        const front = app.sessions.on('front', (isInFront) => isInFront && void ports())
        return () => {
          closed = true
          stop()
          front()
          clearInterval(clock)
        }
      })
    }
  }
}
