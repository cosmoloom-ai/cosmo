import type { SessionKey } from '../../../shared/session'
import { flat, type Work } from '../../../shared/work'
import { MenuItem, SubMenu } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'
import { goTo, openOverlay } from '../../lib/nav'
import { addToDraft } from '../chat/drafts'
import { POPPED } from '../terminals/go'
import { useWork } from './work'

/** Puts text into a session's message box; the user writes the rest there and sends it. */
function sendTo({ root, id, title }: Work, text: string): void {
  addToDraft({ root, id }, text)
  toast({ title: t('term.sent', { name: title }), tone: 'ok', actions: [{ label: t('common.open'), run: () => goTo({ place: 'task', run: id }, root) }] })
}

interface SendMenusProps {
  root: string
  /** What goes into the message, as it stands there: a quote. */
  text: string
  /** The session it comes from. */
  from?: SessionKey
}

/** Hands text to an agent that is there, or to a crew that starts with it. */
export function SendMenus({ root, text, from }: SendMenusProps) {
  const sessions = flat((useWork() ?? []).filter((work) => work.root === root)).filter(({ id, live: runs }) => runs && id !== from?.id)
  const crews = useLive(live.crews.all, root) ?? []
  return (
    <>
      <SubMenu icon="send" label={t('ctx.send_to_agent')}>
        {sessions.map((work) => <MenuItem key={work.id} lead={<AgentGlyph agent={work.agent} size={16} />} onClick={() => sendTo(work, text)}>{work.title}</MenuItem>)}
        {!sessions.length && <MenuItem disabled>{t('term.no_agents')}</MenuItem>}
      </SubMenu>
      {POPPED === null && crews.length > 0 && (
        <SubMenu icon="users" label={t('ctx.send_to_crew')}>
          {crews.map(({ id, name }) => <MenuItem key={id} onClick={() => openOverlay('launcher', { prefill: text, crew: id })}>{name}</MenuItem>)}
        </SubMenu>
      )}
    </>
  )
}
