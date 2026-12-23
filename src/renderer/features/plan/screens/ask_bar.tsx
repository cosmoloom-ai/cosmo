import { useState } from 'react'
import type { Device, ScreenInfo, ScreensState } from '../../../../shared/screens'
import { IconButton } from '../../../kit/button'
import { Segments } from '../../../kit/choice'
import { TextArea } from '../../../kit/field'
import { Icon, type IconName } from '../../../kit/icon'
import { Menu, MenuItem } from '../../../kit/menu'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { askAgent } from '../ask'
import { counted } from '../overview/names'
import { usePlanAgent, WhoPicker } from '../who'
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

/** Asks an agent for a new screen, for a change of the chosen one, or for another design of it. */
export function AskBar({ root, state, screen, notes, autoFocus }: AskProps) {
  const place = `${root} ${screen?.name ?? ''}`
  const [text, setText] = useState(() => drafts.get(place) ?? '')
  const [devices, setDevices] = useState<Device[]>([state.usual])
  const [what, setWhat] = useState<'change' | 'variant'>('change')
  const { who } = usePlanAgent()
  const write = (next: string): void => {
    setText(next)
    drafts.set(place, next)
  }
  const ask = () => {
    const request = text.trim()
    if (!screen) return { do: 'new' as const, request, devices }
    return what === 'variant' ? { do: 'variant' as const, name: screen.name, request } : { do: 'change' as const, name: screen.name, request, notes: [...notes] }
  }
  const ready = text.trim() !== '' || (screen !== null && (what === 'variant' || notes.length > 0))
  const go = async (): Promise<void> => {
    if (!ready) return
    const words = text
    write('')
    if ((await attempt(async () => (await api.screens.ask(root, ask(), who), true))) === undefined) write(words)
  }
  const asTask = (): void => void attempt(async () => {
    askAgent(await api.screens.agentText(root, ask()))
    write('')
  })
  const toggle = (device: Device): void => setDevices((all) => (all.includes(device) ? (all.length > 1 ? all.filter((one) => one !== device) : all) : state.devices.map(({ id }) => id).filter((id) => id === device || all.includes(id))))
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
        <WhoPicker />
        {screen && what === 'change' && notes.length > 0 && <span className={styles.with}>{counted('screens.with_notes', notes.length)}</span>}
        <span className="grow" />
        <IconButton icon="square-pen" tip={t('screens.as_task')} disabled={!ready} onClick={asTask} />
        <button type="button" className={styles.send} disabled={!ready} aria-label={t('screens.generate')} data-tip={t('screens.generate')} onClick={() => void go()}><Icon name="arrow-up" size={16} /></button>
      </footer>
    </div>
  )
}
