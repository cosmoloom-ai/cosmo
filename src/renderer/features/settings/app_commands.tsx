import { useEffect, useRef, useState } from 'react'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Markdown } from '../../kit/markdown'
import { attempt, toast } from '../../kit/toasts'
import { useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import { currentPrefs, setPrefs } from '../../lib/prefs'
import { TellAll } from '../home/tell_all'
import { StopAgents } from './stop_agents'

/** What the menus and the palette do with the app itself, from anywhere. */
export function AppCommands() {
  const update = useLive(live.updates.state, 'all')
  const running = useLive(live.settings.running, 'all')
  const [open, setOpen] = useState<'notes' | 'stop' | 'message' | null>(null)
  const close = (): void => setOpen(null)

  // Once after an update, in passing: it is no reason to stand in the way of what the user came for.
  const updated = update?.is_new ? update.version : null
  useEffect(() => {
    if (updated === null) return
    toast({ id: 'updated', title: t('whats_new.updated', { version: updated }), tone: 'ok', stay: 15_000, actions: [{ label: t('whats_new.open'), run: () => setOpen('notes') }] })
    void api.updates.notesSeen().catch(() => {})
  }, [updated])

  // Once a start: agents outside of Cosmo go on with the older ones until the user has looked at the change.
  const newer = (useLive(live.plugins.everywhere, 'all')?.updates ?? 0) > 0
  const told = useRef(false)
  useEffect(() => {
    if (!newer || told.current) return
    told.current = true
    toast({ id: 'skill-updates', title: t('skills.newer'), detail: t('skills.newer_hint'), stay: 15_000, actions: [{ label: t('common.open'), run: () => openOverlay('settings', { section: 'skills' }) }] })
  }, [newer])

  useCommand('app.theme', () => void attempt(() => api.app.toggleTheme()))
  useCommand('app.checkForUpdates', () => {
    openOverlay('settings', { section: 'general', row: 'update.title' })
    void attempt(() => api.updates.check())
  }, update !== undefined && update.phase.kind !== 'unavailable')
  useCommand('app.restartToUpdate', () => void attempt(() => api.updates.restart()), update?.phase.kind === 'ready')
  // A version that was not installed by an update has no notes of its own.
  useCommand('app.whatsNew', () => (update?.notes ? setOpen('notes') : void attempt(() => api.updates.openPage())))
  useCommand('app.keepAwake', () => void attempt(async () => {
    const keep_awake = currentPrefs().keep_awake === 'off' ? 'on' : 'off'
    await setPrefs({ keep_awake })
    toast({ id: 'keep-awake', title: t(keep_awake === 'on' ? 'awake.now_on' : 'awake.now_off'), tone: 'ok' })
  }))
  useCommand('app.stopAllAgents', () => setOpen('stop'), (running?.agents ?? 0) > 0)
  useCommand('agents.message', () => setOpen('message'), (running?.agents ?? 0) > 0)

  if (open === 'message') return <TellAll onClose={close} />
  if (open === 'stop' && running?.agents) return <StopAgents agents={running.agents} onClose={close} />
  if (open === 'notes' && update?.notes) {
    return (
      <Dialog title={t('whats_new.title', { version: update.version })} onClose={close} footer={<><Button onClick={() => attempt(() => api.updates.openPage())}>{t('whats_new.release_page')}</Button><Button kind="primary" onClick={close}>{t('whats_new.got_it')}</Button></>}>
        <Markdown text={update.notes} />
      </Dialog>
    )
  }
  return null
}
