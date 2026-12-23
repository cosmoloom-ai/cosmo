import { type ComponentType, useEffect } from 'react'
import type { Page, Shown } from '../../shared/page'
import type { CommandId } from '../../shared/shortcuts'
import styles from '../features/pop_outs/pop_outs.module.css'
import { VoiceLayer } from '../features/voice/voice_layer'
import { useWorkspaces } from '../features/workspaces/workspaces'
import { Boundary } from '../kit/boundary'
import { ConfirmHost } from '../kit/confirm'
import { Toasts } from '../kit/toasts'
import { CommandLayer, useCommand } from '../lib/commands'
import { useLocale } from '../lib/i18n'
import { api } from '../lib/ipc'
import { later } from '../lib/later'
import { type Place, usePage } from '../lib/nav'
import { PageHead } from './page_head'
import { type PageProps, PAGES } from './pages'

const OneFile = later(() => import('../features/pop_outs/one_file'), () => <PageHead />)
const OneTerminal = later(() => import('../features/pop_outs/one_terminal'), () => <PageHead />)

const viewOf = (page: Page): ComponentType<PageProps<Place>> | undefined =>
  (page.place === 'code' ? OneFile : page.place === 'terminals' && page.shell ? OneTerminal : PAGES[page.place]) as ComponentType<PageProps<Place>> | undefined

/** What the main window does for this one: it comes to the front with it. */
const LEFT_TO_MAIN: readonly CommandId[] = [
  'app.palette', 'app.settings', 'app.keymap', 'app.openFolder', 'task.new', 'session.new', 'inbox.toggle', 'notifications.toggle', 'editor.quickOpen', 'editor.findInFiles'
]
function LeftToMain({ id }: { id: CommandId }): null {
  useCommand(id, () => void api.popOuts.runInMain(id))
  return null
}

/** A window with one page and nothing else. */
export function Alone({ root }: Shown) {
  useLocale()
  const page = usePage()
  const workspace = useWorkspaces()?.open.find((open) => open.root === root)
  useCommand('app.theme', () => void api.app.toggleTheme())
  useCommand('window.minimize', () => void api.app.minimize())
  useCommand('app.quit', () => void api.app.quit())
  useCommand('tabGroup.close', () => void api.popOuts.close(root, page))
  const View = viewOf(page)
  // The system's switcher and its Window menu name it by what it shows.
  useEffect(() => {
    const name = (): void => {
      const title = document.querySelector('header h1')?.textContent
      if (title) document.title = title
    }
    name()
    const observer = new MutationObserver(name)
    observer.observe(document.getElementById('root')!, { subtree: true, childList: true, characterData: true })
    return () => observer.disconnect()
  }, [])
  return (
    <CommandLayer value="page">
      {LEFT_TO_MAIN.map((id) => <LeftToMain key={id} id={id} />)}
      <main className={styles.window} data-context="tabs">
        <Boundary part={`window ${page.place}`}>
          {workspace && View ? <View workspace={workspace} page={page as never} /> : <PageHead />}
        </Boundary>
      </main>
      <Toasts place="bottom-right" />
      <CommandLayer value="window"><VoiceLayer /></CommandLayer>
      <ConfirmHost />
    </CommandLayer>
  )
}
