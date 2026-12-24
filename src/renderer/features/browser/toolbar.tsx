import { type ReactNode, useEffect, useRef, useState } from 'react'
import { shownAddress } from '../../../core/browser/address'
import { type BrowserKey, type BrowserState, DEVICES, type Device, MOST_TABS, type PageScheme } from '../../../shared/browser'
import { IconButton } from '../../kit/button'
import { Icon, type IconName } from '../../kit/icon'
import { Menu, MenuItem, MenuLine } from '../../kit/menu'
import { attempt } from '../../kit/toasts'
import { useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './browser.module.css'

const DEVICE_ICONS: Record<Device, IconName> = { full: 'monitor', tablet: 'tablet', phone: 'smartphone' }
const SCHEME_ICONS: Record<PageScheme, IconName> = { system: 'monitor-smartphone', light: 'sun', dark: 'moon' }

interface ToolbarProps {
  at: BrowserKey
  state: BrowserState
  /** Counts up whenever the address is asked for. */
  asked: number
  onNewTab: () => void
  onFind: () => void
  onConsole: () => void
  consoleOpen: boolean
  onClose?: () => void
}

/** Where the page goes, how it is looked at, and pointing at something in it. */
export function Toolbar({ at, state, asked, onNewTab, onFind, onConsole, consoleOpen, onClose }: ToolbarProps) {
  const keys = { back: useKeys('browser.back'), forward: useKeys('browser.forward'), reload: useKeys('browser.reload'), point: useKeys('browser.point'), find: useKeys('view.find'), tab: useKeys('browser.newTab'), inspect: useKeys('browser.inspect') }
  const tip = (label: string, key: string | null): string => (key ? `${label} · ${key}` : label)
  const go = (where: 'back' | 'forward' | 'reload' | 'fresh' | 'stop'): void => void attempt(() => api.browser.go(at, where))
  const { url } = state
  return (
    <header className={styles.bar} data-tips="above">
      <IconButton icon="arrow-left" tip={tip(t('browser.back'), keys.back)} disabled={!state.canBack} onClick={() => go('back')} />
      <IconButton icon="arrow-right" tip={tip(t('browser.forward'), keys.forward)} disabled={!state.canForward} onClick={() => go('forward')} />
      <IconButton icon={state.loading ? 'x' : 'rotate-cw'} tip={state.loading ? t('browser.stop') : tip(t('browser.reload'), keys.reload)} disabled={!url} onClick={(event) => go(state.loading ? 'stop' : event.shiftKey ? 'fresh' : 'reload')} />
      <span className={styles.where}>
        <Address at={at} tab={state.active} url={url} icon={state.tabs.find(({ id }) => id === state.active)?.icon ?? null} asked={asked} />
        {/* In the place of the address: a line of its own would move the page away under the pointer. */}
        {state.pointing && <span className={styles.hint} role="status"><Icon name="mouse-pointer-click" size={13} /><span className="cut">{t('browser.pointing')}</span></span>}
      </span>
      <button type="button" className={styles.point} aria-pressed={state.pointing} aria-label={t('browser.point')} data-tip={tip(t('browser.point'), keys.point)} disabled={!url || state.failure !== null} onClick={() => void attempt(() => api.browser.point(at, !state.pointing))}>
        <Icon name="mouse-pointer-click" size={14} /><span>{t('browser.point_short')}</span>
      </button>
      <Menu align="end" trigger={<IconButton icon={DEVICE_ICONS[state.device]} tip={t('browser.view')} />}>
        <LookMenu at={at} state={state} />
      </Menu>
      <button type="button" className={styles.log} aria-pressed={consoleOpen} aria-label={state.errors > 0 ? t('browser.console_errors', { n: state.errors }) : t('browser.console')} data-tip={state.errors > 0 ? t('browser.console_errors', { n: state.errors }) : t('browser.console')} data-errors={state.errors > 0 || undefined} onClick={onConsole}>
        <Icon name={state.errors > 0 ? 'circle-x' : 'square-terminal'} size={14} />{state.errors > 0 && <b>{state.errors > 99 ? '99+' : state.errors}</b>}
      </button>
      <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('browser.more')} />}>
        <MenuItem icon="plus" trail={keys.tab} disabled={state.tabs.length >= MOST_TABS} onClick={onNewTab}>{t('browser.new_tab')}</MenuItem>
        <MenuItem icon="search" trail={keys.find} disabled={!url} onClick={onFind}>{t('browser.find')}</MenuItem>
        <MenuLine />
        <MenuItem icon="copy" disabled={!url} onClick={() => void navigator.clipboard.writeText(url)}>{t('browser.copy_address')}</MenuItem>
        <MenuItem icon="external-link" disabled={!/^https?:/.test(url)} onClick={() => void attempt(() => api.browser.openOutside(at))}>{t('browser.open_external')}</MenuItem>
        <MenuLine />
        <MenuItem icon="refresh-cw" disabled={!url} onClick={() => go('fresh')}>{t('browser.reload_fresh')}</MenuItem>
        <MenuItem icon="code" trail={keys.inspect} disabled={!url} onClick={() => void attempt(() => api.browser.inspect(at))}>{t('browser.inspect')}</MenuItem>
        <MenuItem icon="eraser" hint={t('browser.clear_data_hint')} onClick={() => void attempt(() => api.browser.clearData(at))}>{t('browser.clear_data')}</MenuItem>
      </Menu>
      {onClose && <IconButton icon="x" tip={t('common.close')} onClick={onClose} />}
    </header>
  )
}

/** The address of the page, short while nobody writes there. */
function Address({ at, tab, url, icon, asked }: { at: BrowserKey; tab: string | null; url: string; icon: string | null; asked: number }) {
  const [typed, setTyped] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const shown = useRef(url)
  shown.current = url
  // What stood there was meant for the tab before.
  useEffect(() => setTyped((typed) => (typed === null ? null : shown.current)), [tab])
  useEffect(() => {
    if (asked === 0) return
    field.current?.focus()
    field.current?.select()
  }, [asked])
  return (
    <span className={styles.address}>
      {icon ? <img src={icon} alt="" /> : <Icon name={url.startsWith('file:') ? 'file' : 'globe'} size={13} />}
      <input
        ref={field} value={typed ?? shownAddress(url)} aria-label={t('browser.address')} placeholder={t('browser.address_placeholder')} spellCheck={false}
        onFocus={(event) => {
          const { currentTarget } = event
          setTyped(url === 'about:blank' ? '' : url)
          // `select` also takes the keyboard: not when it is somewhere else by then.
          requestAnimationFrame(() => document.activeElement === currentTarget && currentTarget.select())
        }}
        onBlur={() => setTyped(null)} onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' && typed?.trim()) void attempt(() => api.browser.open(at, typed))
          else if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          // The keyboard goes on in the page.
          event.currentTarget.blur()
          void api.browser.focus(at)
        }}
      />
    </span>
  )
}

function LookMenu({ at, state: { device, scheme, zoom } }: Pick<ToolbarProps, 'at' | 'state'>): ReactNode {
  const look = (change: Parameters<typeof api.browser.look>[1]): void => void attempt(() => api.browser.look(at, change))
  const step = (by: -1 | 0 | 1): void => void attempt(() => api.browser.zoom(at, by))
  return (
    <>
      {(['full', 'tablet', 'phone'] as const).map((one) => (
        <MenuItem key={one} icon={DEVICE_ICONS[one]} checked={device === one} trail={one === 'full' ? undefined : `${DEVICES[one].width} × ${DEVICES[one].height}`} onClick={() => look({ device: one })}>{t(`browser.${one}`)}</MenuItem>
      ))}
      <MenuLine />
      {(['system', 'light', 'dark'] as const).map((one) => <MenuItem key={one} icon={SCHEME_ICONS[one]} checked={scheme === one} onClick={() => look({ scheme: one })}>{t(`browser.scheme_${one}`)}</MenuItem>)}
      <MenuLine />
      <div className={styles.zoom} role="group" aria-label={t('browser.zoom')}>
        <span className="grow">{t('browser.zoom')}</span>
        <IconButton icon="minus" size={24} tip={t('browser.zoom_out')} disabled={zoom <= 25} onClick={() => step(-1)} />
        <button type="button" data-tip={t('browser.zoom_reset')} onClick={() => step(0)}>{zoom}%</button>
        <IconButton icon="plus" size={24} tip={t('browser.zoom_in')} disabled={zoom >= 300} onClick={() => step(1)} />
      </div>
    </>
  )
}
