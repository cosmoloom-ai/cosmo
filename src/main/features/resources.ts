import os from 'node:os'
import { badgeOf } from '../../core/remote'
import { Sampler } from '../../core/resources'
import { KEPT, LOOK_SECS, type ProgramUse, type ResourcesNow, type Use } from '../../shared/resources'
import type { Owner } from '../../shared/programs'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { ownerKey, type Running, runningPrograms } from '../programs'

/** The use of a processor is what was used between two looks: the second comes soon. */
const SECOND_LOOK_MS = 700
/** After a longer pause the history starts anew: it would say nothing of the time between. */
const PAUSE_MS = 10_000
/** A program shown beside a shell has to take more than this. */
const WORTH_NAMING = 20 << 20
/** An agent at rest under which more than this of one processor is used has something running: a build, its tests. */
const BUSY = 0.05
/** So many looks tell that, not one. */
const LOOKS = 5

/** What Cosmo and everything it runs take of the computer. Nothing is read while nobody looks. */
export const resourcesFeature = (app: App) => {
  const sampler = new Sampler()
  const cores = Math.max(1, os.cpus().length)
  const programs = new Map<string, number[]>()
  let all: Use[] = []
  let at = -Infinity
  /** What was seen last. */
  let seen: ProgramUse[] = []

  const share = (cpu: number): number => Math.round((cpu / 100 / cores) * 10_000) / 10_000
  const keep = <T>(list: T[], next: T): T[] => [...list, next].slice(-KEPT)

  async function read(): Promise<ResourcesNow> {
    await sampler.refresh()
    const first = performance.now() - at > PAUSE_MS
    at = performance.now()
    if (first) {
      programs.clear()
      all = []
    }
    const running = runningPrograms(app)
    const inside = new Set(running.flatMap(({ pid }) => sampler.tree(pid)))
    // Those that go on without the app stand under a process of their own.
    const own = new Set([process.pid, ...running.flatMap(({ pid }) => sampler.parent(pid) ?? [])].filter((pid) => pid > 1 && !inside.has(pid)))
    const nested = [...own].filter((pid) => pid === process.pid || !sampler.tree(process.pid).includes(pid))
    const itself = nested.map((pid) => sampler.usage(pid, inside)).reduce((sum, use) => ({ cpu: sum.cpu + use.cpu, memory: sum.memory + use.memory }), { cpu: 0, memory: 0 })

    const used = running.map((one): ProgramUse => {
      const { cpu, memory, processes } = sampler.usage(one.pid)
      const key = ownerKey(one.owner)
      // The first look knows nothing of the processors.
      const history = first ? [] : keep(programs.get(key) ?? [], share(cpu))
      programs.set(key, history)
      const lately = history.slice(-LOOKS)
      const quiet = lately.reduce((sum, share) => sum + share, 0) <= (BUSY / cores) * lately.length
      return {
        owner: one.owner, depth: depthOf(one, running), cpu: share(cpu), memory, processes, history,
        busiest: memory > WORTH_NAMING ? sampler.heaviest(one.pid) : null,
        machine: one.cwd ? badgeOf(one.cwd) : null,
        sleeps: quiet && isAtRest(app, one.owner),
        shown: app.sessions.isOnScreen(one.owner.root, one.owner.id)
      }
    })
    seen = used
    const workspaces = [...Map.groupBy(used, ({ owner }) => owner.root)].map(([root, list]) => ({ root, ...sum(list), programs: inFamilies(list, running) })).sort((a, b) => b.memory - a.memory)
    const appUse = { cpu: share(itself.cpu), memory: itself.memory }
    const total = sum([appUse, ...workspaces])
    if (!first) all = keep(all, total)
    const [taken, memory] = sampler.memory()
    for (const key of programs.keys()) if (!running.some(({ owner }) => ownerKey(owner) === key)) programs.delete(key)
    return { all: total, app: appUse, computer: { cpu: sampler.load(), memory: taken, total: memory }, history: all, workspaces }
  }

  const sleep = ({ root, id }: Pick<Owner, 'root' | 'id'>): boolean => app.sessions.of(root).sleep(id)

  return {
    call: {
      /** An agent at rest stops, and comes back when its session is opened. False: it could not go on, so it was left as it is. */
      sleep,
      /** All of them that are at rest and not on screen; how many. */
      sleepAll: (): number => seen.filter(({ owner, sleeps }) => sleeps && isAtRest(app, owner) && !app.sessions.isOnScreen(owner.root, owner.id) && sleep(owner)).length,
      /** Every agent and every terminal. */
      endAll(): void {
        for (const { owner: { kind, root, id } } of runningPrograms(app)) {
          if (kind === 'session') app.sessions.of(root).stop(id)
          else app.terminals.of(root).close(id)
        }
      }
    },
    live: {
      now: snapshot<'all', ResourcesNow>(read, (_key, changed) => {
        let clock: NodeJS.Timeout | null = null
        const time = (front: boolean): void => {
          if (clock) clearInterval(clock)
          clock = front ? setInterval(changed, LOOK_SECS * 1000) : null
        }
        time(app.sessions.inFront)
        const soon = setTimeout(changed, SECOND_LOOK_MS)
        const stop = app.sessions.on('front', time)
        return () => {
          stop()
          clearTimeout(soon)
          time(false)
        }
      })
    }
  }
}

const sum = (list: readonly Use[]): Use => list.reduce((total, { cpu, memory }) => ({ cpu: total.cpu + cpu, memory: total.memory + memory }), { cpu: 0, memory: 0 })

/** An agent whose turn is over and that left nothing running. */
function isAtRest({ sessions }: App, { kind, root, id }: Owner): boolean {
  const run = kind === 'session' ? sessions.run(root, id) : null
  return run?.state === 'idle' && run.background.length === 0
}

function parentOf({ owner, parent }: Running, all: readonly Running[]): Running | undefined {
  return parent === null ? undefined : all.find((other) => other.owner.kind === 'session' && other.owner.root === owner.root && other.owner.id === parent)
}

const depthOf = (one: Running, all: readonly Running[]): number => {
  const above = parentOf(one, all)
  return above ? depthOf(above, all) + 1 : 0
}

/** The tasks that take most memory first, each with those it started under it; then the terminals. */
function inFamilies(list: readonly ProgramUse[], running: readonly Running[]): ProgramUse[] {
  const of = (key: string): Running => running.find(({ owner }) => ownerKey(owner) === key)!
  const below = (above: string | null): ProgramUse[] => list
    .filter(({ owner }) => {
      const parent = parentOf(of(ownerKey(owner)), running)
      return (parent ? ownerKey(parent.owner) : null) === above
    })
    .toSorted((a, b) => Number(a.owner.kind === 'terminal') - Number(b.owner.kind === 'terminal') || b.memory - a.memory)
    .flatMap((one) => [one, ...below(ownerKey(one.owner))])
  return below(null)
}
