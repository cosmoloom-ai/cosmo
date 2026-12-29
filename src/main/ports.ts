import path from 'node:path'
import * as home from '../core/home'
import { attribute, type Listener, listeners, stop } from '../core/ports'
import { processTable, type ProcessTable, variables } from '../core/process_table'
import * as forwards from '../core/remote/forwards'
import { MachineStore } from '../core/remote'
import { sleep } from '../core/util/async'
import { Emitter } from '../core/util/emitter'
import { coalesce } from '../core/util/timing'
import { samePath } from '../core/util/paths'
import { processAlive } from '../core/util/process_alive'
import { list as worktrees } from '../core/worktrees'
import type { PortList, PortRow } from '../shared/ports'
import type { Owner } from '../shared/programs'
import type { App } from './app'
import { ancestors, ownerKey, runningPrograms, sessionOwner, startedIn } from './programs'
import { why } from './text'

/** Servers start and stop on their own: they are asked for again this often, only while somebody looks. */
const AGAIN_MS = 15_000
const ENDED_MS = 700
/** A program that was asked to end has this long. */
const ENDS_WITHIN_MS = 3_000
const EVERYBODY = new Set(['0.0.0.0', '::', '*', ''])

/** A listener whose start was seen, by its process: it is known again after what started it has ended. */
interface Known {
  owner: Owner
  root: string | null
}

/**
 * The ports the programs of this computer listen on, and who started them. Read when somebody opens the list and then now and then,
 * as long as they look and a window of Cosmo is in front.
 */
export class Ports extends Emitter<{ change: void }> {
  private now: PortList | null = null
  private readonly known = new Map<string, Known>()
  /** Those whose own variables name nobody. */
  private readonly strangers = new Set<string>()
  /** The processes of the rows, by key. */
  private processes = new Map<string, { pid: number; started: number }>()
  private readonly readers = new Set<{ whole: boolean }>()
  private clock: NodeJS.Timeout | null = null
  private scanning: Promise<void> | null = null
  private at = -Infinity

  constructor(private readonly app: App) {
    super()
    app.sessions.on('front', (front) => {
      if (front && this.readers.size > 0 && this.wanted() && performance.now() - this.at > AGAIN_MS) void this.look()
      this.time(front)
    })
    // What it started goes with it, or is left behind.
    app.sessions.on('ended', this.soon)
    app.terminals.on('closed', this.soon)
  }

  /** What was seen last; the first time it is looked for. */
  async list(): Promise<PortList> {
    if (!this.now) await this.look()
    return this.now!
  }

  /** The servers that go on although what started them has ended, as far as anybody looked. */
  left = (): PortRow[] => this.now?.rows.filter((row) => row.left) ?? []

  /** Calls back whenever the list was read again. `whole`: somebody reads all of it, so it is read now; else only what Cosmo started matters. */
  follow(changed: () => void, whole: boolean): () => void {
    const reader = { whole }
    const off = this.on('change', changed)
    this.readers.add(reader)
    this.time(this.app.sessions.inFront)
    if (whole) void this.look()
    return () => {
      off()
      this.readers.delete(reader)
      this.time(this.app.sessions.inFront)
    }
  }

  private time(front: boolean): void {
    const runs = front && this.readers.size > 0
    if (runs === (this.clock !== null)) return
    if (this.clock) clearInterval(this.clock)
    this.clock = runs ? setInterval(() => this.wanted() && void this.look(), AGAIN_MS) : null
  }

  /** A session or a terminal ended: its processes need a moment. */
  private readonly soon = coalesce(() => {
    if (this.clock && this.wanted()) void this.look()
  }, ENDED_MS, ENDED_MS)

  /** While nothing of Cosmo's runs, nothing of it can be left; but once it is looked for what the last time left. */
  private wanted = (): boolean => this.at === -Infinity || [...this.readers].some(({ whole }) => whole) || this.known.size > 0 || runningPrograms(this.app).length > 0

  /** One look at a time; who asks during one gets its answer. */
  look(): Promise<void> {
    return (this.scanning ??= this.scan().finally(() => (this.scanning = null)))
  }

  private async scan(): Promise<void> {
    this.at = performance.now()
    try {
      const [found, table] = await Promise.all([listeners(), processTable()])
      this.now = { rows: await this.rows(found, table), error: null }
    } catch (error) {
      this.now = { rows: this.now?.rows ?? [], error: why(error) }
    }
    this.emit('change')
  }

  private async rows(found: readonly Listener[], table: ProcessTable): Promise<PortRow[]> {
    const { app } = this
    const running = runningPrograms(app)
    const byPid = new Map(running.map((one) => [one.pid, one.owner]))
    const alive = new Set(running.map(({ owner }) => ownerKey(owner)))
    const roots = app.workspaces.all().map(({ root }) => root)
    // The ends of the port forwards are shown with their machines.
    const tunnels = new Set(MachineStore.user().list().flatMap((machine) => machine.forwards.map(({ local_port }) => local_port)).filter((port) => forwards.state(port).kind === 'running'))
    const listed = found.filter(({ port, pid }) => !(tunnels.has(port) && pid !== null && table.get(pid)?.ppid === process.pid))
    const trees = (await Promise.all(roots.map(async (root) => (await worktrees(root).catch(() => [])).map((tree) => ({ root, path: tree.path }))))).flat()
    const folders = [...roots.map((root) => ({ root, path: root })), ...trees.filter((tree) => !samePath(tree.path, tree.root))]
    const placed = new Map(attribute(listed, folders.map((folder) => folder.path), startedIn(running, listed, table)).map((one) => [keyOf(one), folders.find((folder) => folder.path === one.owner)!]))

    const nameOf = (pid: number): string => `${pid} ${table.get(pid)?.started ?? 0}`
    await this.recognise(listed.flatMap(({ pid }) => (pid === null || ancestors(table, pid).some((id) => byPid.has(id) || id === process.pid) ? [] : [{ pid, name: nameOf(pid) }])))

    const seen = new Set<string>()
    this.processes = new Map()
    const rows = listed.map((one): PortRow => {
      const key = keyOf(one)
      const { pid } = one
      const started = (pid !== null && table.get(pid)?.started) || 0
      const process_ = nameOf(pid ?? 0)
      if (pid !== null) this.processes.set(key, { pid, started })
      const above = pid === null ? [] : ancestors(table, pid)
      const starter = above.map((id) => byPid.get(id)).find((owner) => owner !== undefined)
      const place = placed.get(key)
      if (starter) this.known.set(process_, { owner: starter, root: starter.root || null })
      seen.add(process_)
      const known = this.known.get(process_)
      const owner = known?.owner ?? null
      // The app and what it needs itself belong to no project, whatever folder their command names.
      const own = owner === null && above.includes(process.pid)
      return {
        key, port: one.port, pid, ...programOf(one), folder: one.cwd && one.cwd !== '/' ? home.short(one.cwd) : null, open: EVERYBODY.has(one.address), owner,
        left: owner !== null && !starter && !alive.has(ownerKey(owner)),
        root: own ? null : owner?.root || place?.root || null, tree: place && place.path !== place.root ? path.basename(place.path) : null, own
      }
    })
    for (const names of [this.known, this.strangers]) for (const process_ of names.keys()) if (!seen.has(process_)) names.delete(process_)
    return rows
  }

  /** A server that was put into the background stands under nobody any more. What it was started with still names its session or terminal. */
  private async recognise(programs: readonly { pid: number; name: string }[]): Promise<void> {
    const fresh = programs.filter(({ name }) => !this.known.has(name) && !this.strangers.has(name))
    const said = await variables(fresh.map(({ pid }) => pid), ['COSMO_WORKSPACE', 'COSMO_RUN_ID', 'COSMO_PANE_ID']).catch(() => new Map<number, Record<string, string>>())
    for (const { pid, name } of fresh) {
      const owner = this.named(said.get(pid) ?? {})
      if (owner) this.known.set(name, { owner, root: owner.root || null })
      else this.strangers.add(name)
    }
  }

  private named({ COSMO_WORKSPACE: root, COSMO_RUN_ID: run, COSMO_PANE_ID: pane }: Record<string, string>): Owner | null {
    // Of a project that is not open, or of another Cosmo.
    const open = this.app.sessions.all().find((one) => one.root === root)
    if (run) {
      const session = open?.orchestrator.runs().find(({ id }) => id === run)
      return open && session ? sessionOwner(open.root, session) : null
    }
    if (!pane) return null
    const running = runningPrograms(this.app).find(({ owner }) => owner.kind === 'terminal' && owner.id === pane)
    return running?.owner ?? (open ? { kind: 'terminal', root: open.root, id: pane, title: '', n: null, agent: null, status: null } : null)
  }

  /**
   * Asks what listens on a port to end. False: it is still there; `force` ends it then. What the row said is looked up again first:
   * its process may have gone, and its id may be another program's by now.
   */
  async stop(key: string, force: boolean): Promise<boolean> {
    const target = this.processes.get(key)
    if (!target || (await processTable(0)).get(target.pid)?.started !== target.started) {
      await this.look()
      return true
    }
    await stop(target.pid, force)
    const until = performance.now() + ENDS_WITHIN_MS
    while (processAlive(target.pid) && performance.now() < until) await sleep(50)
    const gone = !processAlive(target.pid)
    // One that was under way began before.
    await this.scanning
    // Whoever waits is told now: on Windows a look takes seconds.
    if (gone && this.now) {
      this.now = { ...this.now, rows: this.now.rows.filter(({ pid }) => pid !== target.pid) }
      this.emit('change')
    }
    void this.look()
    return gone
  }
}

/** Programs that run others: what they run says more. */
const RUNTIME = /^(node|bun|deno|python[\d.]*|ruby|php|perl)$/i
/** `node …/node_modules/.bin/vite --port 5173` is vite, run by node. */
export function programOf({ process, command }: Pick<Listener, 'process' | 'command'>): Pick<PortRow, 'program' | 'runtime'> {
  const runtime = process.replace(/\.exe$/i, '')
  const script = RUNTIME.test(runtime) ? /^(?:"[^"]*"|\S+)(?:\s+(?:run|-m|-\S+))*\s+(?:"([^"]+)"|(\S+))/.exec(command) : null
  const file = script?.[1] ?? script?.[2]
  // An entry file is called like many others: its folder says whose it is.
  const parts = file?.split(/[\\/]/).filter(Boolean) ?? []
  const name = parts.at(-1)?.replace(/\.(c|m)?[jt]sx?$|\.(py|rb|php|pl)$/, '')
  const said = name && /^(index|main|cli|bin)$/.test(name) ? parts.filter((part) => !/^(dist|bin|lib|src|build)$/.test(part)).at(-2) ?? name : name
  return said && !said.startsWith('-') ? { program: said, runtime } : { program: runtime, runtime: null }
}

const keyOf = ({ pid, port }: Pick<Listener, 'pid' | 'port'>): string => `${pid ?? ''}:${port}`
