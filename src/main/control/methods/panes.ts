import { MethodError } from '../../../core/control'
import { dir, encodeKeys, keysParam, Matcher, parseKeys, read, ReadSource, RECENT_ROWS, splitAxis } from '../../../core/pane_api'
import { invalid } from '../../../core/pane_api/errors'
import { type Dir, Pane, paneSession } from '../../../core/panes'
import { agentByName } from '../../../core/orchestrator/agent_name'
import type { TermSession } from '../../../core/term'
import type { TerminalKey } from '../../../shared/terminals'
import type { Desk, Methods, Params } from '../method'
import { missing } from '../rooms'
import { followOutput, until } from '../waits'

const DIRS: Dir[] = ['left', 'right', 'up', 'down']
/** Most rows a wait searches. */
const SEARCHED_ROWS = 1000
/** How far `pane.resize` moves a divider when not told. */
const STEP = 0.05

/** `cosmo pane …`: the terminals in their tabs, by handle. */
export function paneMethods({ app, book, rooms, records }: Desk): Methods {
  const { terminals } = app
  const shells = (root: string) => terminals.of(root)
  /** The terminal a call is about: `terminal`, else the caller's, else the one the user looked at. */
  const about = (params: Params, workspace: string | null): TerminalKey => rooms.pane(params.text('terminal'), params.text('caller'), workspace)
  const layoutOf = (key: TerminalKey) => records.geometry(rooms.tabOf(key))

  /** Types into a terminal, now or once its shell runs. */
  const type = (key: TerminalKey, use: (session: TermSession) => void): void => {
    const run = paneSession(key.id)
    if (run === null ? shells(key.root).with(key.id, use) : withSession(key, use)) return
    throw new MethodError(run === null ? 'failed' : 'agent_not_running', 'the terminal is not running')
  }
  const withSession = (key: TerminalKey, use: (session: TermSession) => void): boolean => {
    const session = terminals.session(key)
    if (session) use(session)
    return session !== null
  }

  return {
    'pane.list'(params, { workspace }) {
      const named = params.text('workspace')
      const roots = named === null && workspace === null ? rooms.roots : [rooms.workspace(named, workspace)]
      return { terminals: roots.flatMap((root) => rooms.shells(root).map(({ id }) => records.terminal({ root, id }))) }
    },
    'pane.get': (params, { workspace }) => records.terminal(about(params, workspace)),
    'pane.geometry'(params, { workspace }) {
      const key = about(params, workspace)
      const { layout } = rooms.tabOf(key)
      const next = DIRS.map((side) => [side, Pane.neighbor(layout, key.id, side)] as const)
      return {
        terminal: records.paneHandle(key), edges: Object.fromEntries(next.map(([side, id]) => [side, id === null])),
        neighbors: Object.fromEntries(next.map(([side, id]) => [side, id && records.paneHandle({ root: key.root, id })])), layout: layoutOf(key)
      }
    },
    'pane.focus'(params, { workspace }) {
      const from = about(params, workspace)
      const direction = params.text('direction')
      const id = direction === null ? from.id : Pane.neighbor(rooms.tabOf(from).layout, from.id, dir(direction))
      if (id === null) return { changed: false, terminal: null, reason: 'no terminal in that direction' }
      const to = { root: from.root, id }
      rooms.showTerminal(to)
      return { changed: true, terminal: records.paneHandle(to) }
    },
    'pane.split'(params, { workspace }) {
      const key = about(params, workspace)
      const axis = splitAxis(params.text('direction') ?? 'right')
      const id = terminals.create(key.root, { folder: params.text('cwd') ?? terminals.folder(key), beside: { beside: key.id, axis, before: false } })
      const ratio = params.number('ratio')
      if (ratio !== null) shells(key.root).editLayout(id, (layout) => {
        const path = Pane.pathTo(layout, key.id)!
        return Pane.setRatio(layout, path.slice(0, -1), path.at(-1)!, ratio)
      })
      const added = { root: key.root, id }
      if (params.is('focus')) rooms.showTerminal(added)
      return records.terminal(added)
    },
    'pane.resize'(params, { workspace }) {
      const key = about(params, workspace)
      const side = dir(params.need('direction'))
      const changed = shells(key.root).editLayout(key.id, (layout) => Pane.resizeToward(layout, key.id, side, params.number('amount') ?? STEP))
      return { changed, layout: layoutOf(key), ...(!changed && { reason: 'nothing to resize on that side' }) }
    },
    'pane.swap'(params, { workspace }) {
      const key = about(params, workspace)
      const { layout } = rooms.tabOf(key)
      const [other, direction] = [params.text('with'), params.text('direction')]
      if (other === null && direction === null) throw invalid('give `direction` or `with`')
      const id = other === null ? Pane.neighbor(layout, key.id, dir(direction!)) : rooms.pane(other, null, null).id
      const reason = id === null ? 'no terminal in that direction' : id === key.id ? 'that is the same terminal' : Pane.contains(layout, id) ? null : 'the terminals are in different tabs'
      const changed = reason === null && shells(key.root).editLayout(key.id, (at) => Pane.swap(at, key.id, id!))
      return { changed, layout: layoutOf(key), ...(reason !== null && { reason }) }
    },
    'pane.rename'(params) {
      const key = rooms.pane(params.need('terminal'), null, null)
      if (paneSession(key.id) !== null) throw missing(`terminal ${params.text('terminal')}`)
      shells(key.root).rename(key.id, params.text('name'))
      return records.terminal(key)
    },
    'pane.close'(params) {
      const key = rooms.pane(params.need('terminal'), null, null)
      shells(key.root).close(key.id)
      return { closed: true }
    },

    'pane.read'(params) {
      const key = rooms.terminal(params.need('terminal'))
      const source = ReadSource.parse(params.get('source'))
      const ansi = params.text('format') === 'ansi'
      const session = terminals.session(key)
      // A shell that starts has nothing to read yet.
      if (!session && (paneSession(key.id) !== null || !shells(key.root).live(key.id))) throw new MethodError('failed', 'the terminal is not running')
      return { terminal: records.paneHandle(key), source, format: ansi ? 'ansi' : 'text', ...readText(session, source, params.count('lines'), ansi) }
    },
    'pane.input'(params) {
      const key = rooms.terminal(params.need('terminal'))
      const [text, names] = [params.get('text') ?? '', keysParam(params.get('keys'))]
      const keys = names.length ? parseKeys(names) : []
      if (typeof text !== 'string' || (!text && !keys.length)) throw invalid('give `text`, `keys` or both')
      // In one write: what is typed meanwhile must not come between the text and its keys.
      type(key, (session) => session.input(session.with((vt) => Buffer.concat([text ? vt.encodePaste(text) : Buffer.alloc(0), encodeKeys(vt, keys)]))))
      return {}
    },
    'pane.wait'(params, _request, gone) {
      const key = rooms.terminal(params.need('terminal'))
      const matcher = Matcher.fromParams(params.raw)
      const wanted = ReadSource.parse(params.get('source'))
      // A line that was too long for the window is one line.
      const source = wanted === 'recent' ? 'recent-unwrapped' : wanted
      const rows = Math.min(params.count('lines') ?? RECENT_ROWS, SEARCHED_ROWS)
      const look = (): object | null => {
        const session = terminals.session(key)
        if (!session) {
          if (paneSession(key.id) === null && shells(key.root).live(key.id)) return null
          throw new MethodError('failed', 'the terminal closed')
        }
        const { text, revision } = readText(session, source, rows, false)
        const line = matcher.find(text)
        return line === null ? null : { terminal: records.paneHandle(key), line, revision, text }
      }
      if (paneSession(key.id) === null) shells(key.root).wake(key.id)
      return until(look, (changed) => followOutput(app, key, changed), { ms: params.number('timeout_ms'), gone, late: 'no matching output in time' })
    },
    'pane.annotate'(params) {
      const key = rooms.terminal(params.need('terminal'))
      const run = paneSession(key.id)
      const only = params.text('for_agent')
      const labels = only === null || (run === null ? shells(key.root).agents.get(key.id)?.label === only : app.sessions.run(key.root, run)?.agent === (agentByName(only) ?? only))
      book.notesOn(run ?? key.id).annotate(params.raw, labels)
      return records.terminal(key)
    }
  }
}

/** The text of a terminal, and the number of its state. */
export function readText(session: TermSession | null, source: ReadSource, lines: number | null, ansi: boolean): { text: string; revision: number; truncated: boolean } {
  if (!session) return { text: '', revision: 0, truncated: false }
  return { ...session.with((vt) => read(vt, source, lines, ansi)), revision: session.generation() }
}
