import { useState } from 'react'
import type { Device, ScreenInfo, ScreensState } from '../../../../shared/screens'
import { Segments } from '../../../kit/choice'
import { TextArea } from '../../../kit/field'
import { Icon, type IconName } from '../../../kit/icon'
import { Menu, MenuItem } from '../../../kit/menu'
import { attempt } from '../../../kit/toasts'
import { counted, t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { ChatPicker, tellSent, useChat } from '../chat'
import styles from './screens.module.css'

export const DEVICE_ICONS: Record<Device, IconName> = { web: 'app-window', desktop: 'monitor', tablet: 'tablet', mobile: 'smartphone' }

interface AskProps {
  root: string
  state: ScreensState
  /** The screen it is about; null: a new one. */
  screen: ScreenInfo | null
  /** Notes on it no agent has yet: they go with the request. */
  notes: readonly string[]
  autoFocus?: boolean
}

/** Drafts by what they are about: another screen has a request of its own. */
const drafts = new Map<string, string>()
/** What new screens of a project were designed for last. */
const lastDevices = new Map<string, readonly Device[]>()

/** Asks an agent in a chat for a new screen, for a change of the chosen one, or for another design of it. */
export function AskBar({ root, state, screen, notes, autoFocus }: AskProps) {
  const place = `${root} ${screen?.name ?? ''}`
  const [text, setText] = useState(() => drafts.get(place) ?? '')
  const [devices, setDevices] = useState<readonly Device[]>(() => lastDevices.get(root) ?? ['web'])
  const [what, setWhat] = useState<'change' | 'variant'>('change')
  const chat = useChat(root)
  const write = (next: string): void => {
    setText(next)
    drafts.set(place, next)
  }
  const wordsFor = (request: string): Promise<string> | string => {
    if (screen) return api.screens.agentText(root, what === 'variant' ? { do: 'variant', name: screen.name, request } : { do: 'change', name: screen.name, request, notes: [...notes] })
    const names = state.devices.filter(({ id }) => devices.includes(id)).map(({ id, w, h }) => `${t(`screens.${id}`)} (${w} × ${h})`)
    return t(names.length > 1 ? 'screens.ask_new_n' : 'screens.ask_new', { request, devices: names.join(', ') })
  }
  const ready = text.trim() !== '' || (screen !== null && (what === 'variant' || notes.length > 0))
  const go = async (): Promise<void> => {
    if (!ready) return
    const words = text
    write('')
    const id = await attempt(async () => {
      const title = chat.to?.title ?? (words.trim() || screen!.title)
      const to = await chat.send(await wordsFor(words.trim()), title)
      tellSent(root, to, title)
      if (screen && what === 'change' && notes.length) await api.screens.notesSent(root, screen.name, [...notes])
      return to
    })
    if (id === undefined) write(words)
  }
  const toggle = (device: Device): void => {
    const next = state.devices.map(({ id }) => id).filter((id) => devices.includes(id) !== (id === device))
    if (!next.length) return
    setDevices(next)
    lastDevices.set(root, next)
  }
  return (
    <div className={styles.ask}>
      <TextArea
        bare rows={1} maxRows={8} autoFocus={autoFocus} value={text} onChange={write} onEnter={() => void go()} aria-label={t('screens.request')}
        placeholder={screen ? t(what === 'variant' ? 'screens.variant_placeholder' : 'screens.change_placeholder', { title: screen.title }) : t('screens.describe_placeholder')}
      />
      <footer>
        {screen ? (
          <Segments label={t('screens.what')} value={what} onChange={setWhat} items={[{ value: 'change', label: t('screens.change') }, { value: 'variant', label: t('screens.another') }]} />
        ) : (
          <Menu side="top" trigger={<button type="button" className={styles.devices} aria-label={t('screens.design_for')} data-tip={t('screens.design_for')}><Icon name={DEVICE_ICONS[devices[0]!]} />{devices.length > 1 ? t('screens.devices_n', { n: devices.length }) : t(`screens.${devices[0]!}`)}<Icon name="chevron-down" size={12} /></button>}>
            {state.devices.map(({ id, w, h }) => <MenuItem key={id} keepOpen icon={DEVICE_ICONS[id]} checked={devices.includes(id)} hint={`${w} × ${h}`} onClick={() => toggle(id)}>{t(`screens.${id}`)}</MenuItem>)}
          </Menu>
        )}
        {screen && what === 'change' && notes.length > 0 && <span className={styles.with}>{counted('screens.with_notes', notes.length)}</span>}
        <span className="grow" />
        <ChatPicker chat={chat} />
        <button type="button" className={styles.send} disabled={!ready} aria-label={t('design.send')} data-tip={t('design.send')} data-testid="screen-ask-send" onClick={() => void go()}><Icon name="arrow-up" size={16} /></button>
      </footer>
    </div>
  )
}
