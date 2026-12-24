import { MethodError, type Request, Server } from '../../core/control'
import * as emulator from '../../core/emulator'
import { checkSubscriptions } from '../../core/pane_api'
import { fields } from '../../core/util/fields'
import type { App } from '../app'
import { Book } from './book'
import { Events } from './events'
import { type Desk, type Methods, Params } from './method'
import { agentMethods } from './methods/agents'
import { appMethods } from './methods/app'
import { browserMethods } from './methods/browser'
import { layoutMethods } from './methods/layouts'
import { paneMethods } from './methods/panes'
import { projectMethods } from './methods/project'
import { taskMethods } from './methods/tasks'
import { terminalMethods } from './methods/terminals'
import { workspaceMethods } from './methods/workspaces'
import { Records } from './records'
import { Rooms } from './rooms'

/** Answers the `cosmo` command, and agents' tools: what is open here, and what they may have the app do. */
export class Control {
  private server: Server | null = null
  private closed = false
  private readonly events: Events
  private readonly methods: Methods
  private readonly stops: (() => void)[]

  constructor(private readonly app: App) {
    const book = new Book()
    const rooms = new Rooms(app, book)
    const records = new Records(rooms)
    this.events = new Events(rooms, records, { hasSubscribers: () => this.server?.hasSubscribers() ?? false, emit: (event) => this.server?.emit(event) })
    const desk: Desk = { app, book, rooms, records, events: this.events }
    this.methods = {
      ...appMethods(desk), ...workspaceMethods(desk), ...terminalMethods(desk), ...paneMethods(desk), ...layoutMethods(desk), ...agentMethods(desk), ...taskMethods(desk), ...projectMethods(desk), ...browserMethods(desk),
      'events.subscribe': ({ raw }) => {
        checkSubscriptions(raw)
        this.events.begin()
        return { subscribed: true }
      }
    }
    this.stops = [
      app.workspaces.on('change', () => this.announce()),
      app.sessions.on('run', ({ root, id }) => {
        const run = app.sessions.run(root, id)
        // Counted as it happens, so that who asks later knows how often it changed.
        if (run) records.noteStatus(run)
        else book.forget(id)
      })
    ]
  }

  /** Listens from now on. Terminals and agents learn from their environment where. */
  async start(): Promise<void> {
    const server = await Server.start((request, gone) => this.answer(request, gone))
    if (this.closed) return server.close()
    this.server = server
    this.announce()
  }

  private announce(): void {
    this.server?.announce(this.app.workspaces.all().map(({ root }) => root), this.app.workspaces.onScreen)
  }

  /** The result of one call. Throws a `MethodError` with its code. */
  answer(request: Request, gone: AbortSignal): unknown {
    const params = new Params(fields(request.params ?? {}))
    const { method } = request
    const [area, command = ''] = [method.slice(0, method.indexOf('.')), method.slice(method.indexOf('.') + 1)]
    if (area === 'computer') return this.app.computerUse.call(command, params.text('session') ?? '', params.raw)
    if (area === 'emulator') return emulator.execute(command, params.raw)
    const answer = Object.hasOwn(this.methods, method) ? this.methods[method] : undefined
    if (!answer) throw new MethodError('unknown_method', `unknown method \`${method}\``)
    return answer(params, request, gone)
  }

  /** The methods it answers, but for `computer.*` and `emulator.*`. */
  get names(): string[] {
    return Object.keys(this.methods)
  }

  close(): void {
    this.closed = true
    for (const stop of this.stops) stop()
    this.events.close()
    this.server?.close()
    this.server = null
  }
}
