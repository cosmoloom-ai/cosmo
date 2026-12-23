import { AgentKind } from '../../core/providers'
import { FLOATING } from '../../shared/terminals'
import type { Notices } from '../notices'
import { text } from '../text'
import type { Terminals } from '.'

/** Programs in terminals the user does not look at ask for notices, and agents started there by hand wait or finish. */
export function tellOfTerminals(terminals: Terminals, notices: Notices): void {
  const about = (root: string): { root: string | null } => ({ root: root === FLOATING ? null : root })
  terminals.on('notification', ({ root, id, title, body }) => {
    const shell = terminals.of(root).get(id)
    notices.say({ title: title || shell?.entry.name || text('term.name'), text: body, ...about(root) })
  })
  terminals.on('notice', ({ root, id, kind }) => {
    const agent = terminals.of(root).agents.get(id)
    if (!agent || terminals.isOnScreen(root, id)) return
    const name = agent.kind ? AgentKind.label(agent.kind) : agent.label
    notices.say({ title: text(`toast.${kind}`, { agent: name }), text: agent.message ?? '', agent: agent.kind, ...about(root) }, kind === 'needs_you' ? 'request' : 'done')
  })
}
