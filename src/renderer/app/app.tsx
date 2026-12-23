import { useEffect } from 'react'
import type { Message } from '../../shared/app'
import { CrashOffer } from '../features/crash/crash'
import { NoticePanel } from '../features/notices/bell'
import { NoticeCards } from '../features/notices/cards'
import { QuitQuestion } from '../features/quitting/quit_question'
import { PopCommands } from '../features/pop_outs/pop_commands'
import { TerminalLayer } from '../features/terminals/terminal_layer'
import { TrustDialog } from '../features/workspaces/trust'
import { chooseFolder, switchTo, useOpenWorkspace, useWorkspaces } from '../features/workspaces/workspaces'
import { Boundary } from '../kit/boundary'
import { ConfirmHost } from '../kit/confirm'
import { attempt, toast, Toasts } from '../kit/toasts'
import { CommandLayer, useCommand } from '../lib/commands'
import { t, useLocale } from '../lib/i18n'
import { later } from '../lib/later'
import { api, follow, live } from '../lib/ipc'
import { currentPage, goTo, toggleNotices, useNav, usePage, useRoot } from '../lib/nav'
import { setPrefs, usePrefs } from '../lib/prefs'
import styles from './frame.module.css'
import { OverlayLayer } from './overlays'
import { PageOnScreen } from './pages'
import { Sidebar } from './sidebar'
import { Welcome } from './welcome'

const Onboarding = later(() => import('../features/onboarding/onboarding'))

function say({ title, detail, tone, on }: Message): void {
  const { place, ...page } = currentPage()
  if (on && on.root === useNav.getState().root && on.page.place === place && 'view' in on.page && 'view' in page && on.page.view === page.view) return
  toast({ title, detail, tone, stay: tone === 'err' ? 10_000 : undefined, actions: on && [{ label: t('common.open'), run: () => goTo(on.page, on.root) }] })
}

/** Commands that work on every page. */
function useAppCommands(): void {
  useCommand('app.openFolder', chooseFolder)
  useCommand('app.reloadConfig', () => attempt(async () => {
    await api.app.reloadConfig()
    toast({ title: t('config.reloaded'), tone: 'ok' })
  }))
  useCommand('app.onboarding', () => attempt(() => setPrefs({ onboarding: 'pending' })))
  useCommand('app.quit', () => void api.app.quit())
  useCommand('window.minimize', () => void api.app.minimize())
  useCommand('notifications.toggle', toggleNotices)
  useCommand('workspace.board', () => goTo({ place: 'home', view: 'board' }))
  useCommand('workspace.show', (root) => (typeof root === 'string' ? switchTo(root) : false))
}

export function App() {
  useLocale()
  useAppCommands()
  const list = useWorkspaces()
  useOpenWorkspace(list)
  const root = useRoot()
  const hidden = usePrefs((prefs) => prefs.sidebar.hidden)
  const position = usePrefs((prefs) => prefs.notices.position)
  const isNew = usePrefs((prefs) => prefs.onboarding === 'pending')
  useEffect(() => follow(live.app.messages, 'all', (update) => { if ('patch' in update) say(update.patch) }), [])

  const page = usePage()
  const isOpen = list?.open.some((open) => open.root === root) ?? false
  useEffect(() => void api.app.shows(root && isOpen ? { root, page } : null), [root, isOpen, page])

  const isReady = list !== undefined
  useEffect(() => {
    if (isReady) void api.app.ready()
  }, [isReady])

  // Nothing until it is known what is open: a welcome that goes away at once would only flicker.
  if (!list) return null
  const workspace = list.open.find((open) => open.root === root)
  return (
    <>
      {workspace ? <div className={styles.app} data-wide={hidden || undefined}><Boundary part="sidebar"><Sidebar workspace={workspace} /></Boundary><PageOnScreen workspace={workspace} /></div> : <Welcome recent={list.recent} />}
      <Toasts place={position} />
      <Boundary part="notices" instead={null}><CommandLayer value="window"><NoticeCards /><NoticePanel /></CommandLayer></Boundary>
      <PopCommands root={workspace?.root ?? null} />
      <Boundary part="floating terminal" instead={null}><TerminalLayer root={workspace?.root ?? null} /></Boundary>
      {isNew ? <Onboarding /> : <TrustDialog />}
      <QuitQuestion />
      <OverlayLayer />
      <Boundary part="crash report" instead={null}><CrashOffer /></Boundary>
      <ConfirmHost />
    </>
  )
}
