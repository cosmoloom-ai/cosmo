import { MethodError } from '../../../core/control'
import { lastLines, splitAxis } from '../../../core/pane_api'
import type { Shell } from '../../../core/shells'
import type { TerminalKey } from '../../../shared/terminals'
import type { Desk, Methods, Params } from '../method'
import { nameOf } from '../records'
import { missing } from '../rooms'

/** `cosmo terminal …`: the terminals of a workspace by their ids. */
export function terminalMethods({ app, rooms }: Desk): Methods {
  const { terminals } = app
  const about = (params: Params): TerminalKey & { shell: Shell } => {
    const key = rooms.terminal(params.need('id'))
    const shell = terminals.of(key.root).get(key.id)
    if (!shell) throw missing(`terminal ${params.text('id')}`)
    return { ...key, shell }
  }
  const record = (root: string, shell: Shell) => ({
    id: shell.id, n: shell.entry.n, name: nameOf(shell), cwd: terminals.folder({ root, id: shell.id }), running: shell.status !== 'failed' && (shell.session === null || shell.session.tryWait() === null),
    starting: shell.status === 'starting' || shell.status === 'waiting', title: shell.session?.title() ?? '', error: shell.error
  })

  return {
    'terminal.list'(_params, { workspace }) {
      const root = rooms.workspace(null, workspace)
      return rooms.shells(root).map((shell) => record(root, shell))
    },
    'terminal.show'(params) {
      const { root, shell } = about(params)
      return { ...record(root, shell), quiet_ms: Math.round(shell.session?.quietFor() ?? 0) }
    },
    'terminal.read'(params) {
      const { shell } = about(params)
      const { text } = lastLines((shell.session?.lines() ?? []).join('\n').trimEnd(), params.count('limit', 'lines'))
      return { lines: text ? text.split('\n') : [] }
    },
    'terminal.send'(params) {
      const { root, id } = about(params)
      const [text, enter, shells] = [String(params.get('text') ?? ''), params.is('enter'), terminals.of(root)]
      const typed = !text ? shells.input(id, enter ? '\r' : '') : enter ? shells.sendMessage(id, text) : shells.paste(id, text)
      if (!typed) throw new MethodError('failed', 'the terminal is not running')
      return {}
    },
    'terminal.create'(params, { workspace }) {
      const root = rooms.workspace(params.text('workspace'), workspace)
      const id = terminals.create(root, { folder: params.text('cwd') ?? root })
      if (params.is('focus')) rooms.showTerminal({ root, id })
      return { id }
    },
    'terminal.split'(params) {
      const { root, id } = about(params)
      const axis = splitAxis(params.text('direction') ?? 'right')
      return { id: terminals.create(root, { folder: terminals.folder({ root, id }), beside: { beside: id, axis, before: false } }) }
    },
    'terminal.focus'(params) {
      rooms.showTerminal(about(params))
      return {}
    },
    'terminal.rename'(params) {
      const { root, id } = about(params)
      terminals.of(root).rename(id, params.text('name'))
      return {}
    },
    'terminal.close'(params) {
      const { root, id } = about(params)
      terminals.of(root).close(id)
      return {}
    }
  }
}
