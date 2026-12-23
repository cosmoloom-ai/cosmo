import fs from 'node:fs'
import path from 'node:path'
import * as control from '../../control'
import { Store } from '../../store'
import { ToolError } from './tool'

/** Calls that answer at once. */
const QUICK_MS = 30_000

/** How long to wait for an answer that may take `ms`: that and a margin. */
const patience = (ms: number): number => ms + 10_000

/** Where the server works: the workspace, and who is asking. */
export class Session {
  readonly store: Store

  constructor(
    readonly root: string,
    /** The session's run id: questions are answered to it. */
    readonly run: string | null,
    readonly role: string,
  ) {
    this.store = new Store(root)
  }

  /** Writes need the workspace's `.cosmo` folder: without it they would make one wherever the server happened to start. */
  writable(): Store {
    if (!fs.statSync(this.store.root(), { throwIfNoEntry: false })?.isDirectory()) {
      throw new ToolError(`${this.root} is not a Cosmo workspace (no .cosmo folder); start the server with --workspace`)
    }
    return this.store
  }

  /** A path for the app: relative ones are from the workspace. */
  absolute = (p: string): string => path.resolve(this.root, p)

  /** One call to the app that holds this workspace; `null` parameters are left out. A call that waits says for how long. */
  async app(method: string, params: Record<string, unknown> = {}, waitMs?: number): Promise<unknown> {
    const app = control.pick(await control.instances(), this.root)
    if (!app) {
      const files = "The workspace's files (tasks, memory, requirements, manifest, diagrams, screens) can still be read and changed with the other tools."
      throw new ToolError(`${control.CallError.notRunning().message}. ${files}`)
    }
    const given = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== null))
    return control.call(app, method, given, this.root, waitMs === undefined ? QUICK_MS : patience(waitMs))
  }
}
