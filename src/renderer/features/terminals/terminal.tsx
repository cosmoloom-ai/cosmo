import { type DragEvent, type MouseEvent, type ReactNode, useEffect, useEffectEvent, useRef, useState } from 'react'
import type { TerminalSettings } from '../../../core/term_settings'
import type { TerminalKey } from '../../../shared/terminals'
import { cx } from '../../kit/cx'
import { Leaving } from '../../kit/leave'
import { useContextMenu } from '../../kit/menu'
import { useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'
import { FindBar, type Found } from './find'
import { openLink } from './go'
import { LinkItems, TerminalMenu } from './menu'
import { usePaste } from './paste'
import styles from './terminal.module.css'
import type { CopyState } from './view/copy_mode'
import { Screen } from './view/screen'

export interface TerminalProps {
  at: TerminalKey
  /** Its name, for screen readers. */
  name: string
  /** Not 0: it gets the keyboard when it is shown, and again whenever this changes. */
  focus?: number
  /** An agent runs in it: it reads a copied picture itself. */
  agent?: boolean
  onFocus?: () => void
  onEnded?: (success: boolean) => void
  /** Nothing is on it yet. */
  waiting?: ReactNode
  /** What its menu has besides what every terminal can do. */
  menu?: ReactNode
}

const NOTHING: Found = { total: 0, current: 0, done: true }
const FLASH_MS = 1200
/** Terminals whose right-clicks go to the program, or not, other than the settings say. */
const rightClicks = new Map<string, boolean>()

export const useTerminalSettings = (): Readonly<TerminalSettings> | undefined => useLive(live.terminalSettings.all, 'all')

/** A terminal as wide and high as its place: a shell's, or a session's own. */
export function TerminalScreen(props: TerminalProps) {
  const settings = useTerminalSettings()
  // Images are decided when it is made.
  return settings ? <Shown key={`${props.at.root} ${props.at.id} ${settings.inline_images}`} {...props} settings={settings} /> : <div className={styles.terminal} />
}

function Shown({ at, name, focus = 0, agent = false, onFocus, onEnded, waiting, menu, settings }: TerminalProps & { settings: Readonly<TerminalSettings> }) {
  const box = useRef<HTMLDivElement>(null)
  const screen = useRef<Screen | null>(null)
  const [ready, setReady] = useState(false)
  const [hasKeyboard, setHasKeyboard] = useState(false)
  const [copyState, setCopyState] = useState<CopyState | null>(null)
  const [words, setWords] = useState<string | null>(null)
  const [found, setFound] = useState(NOTHING)
  const [dropping, setDropping] = useState(false)
  const [flash, setFlash] = useState<string | null>(null)
  const id = `${at.root} ${at.id}`
  const [toProgram, setToProgram] = useState(() => rightClicks.get(id) ?? settings.right_click_to_programs)
  const paste = usePaste(at, () => screen.current, agent)

  const find = (): void => setWords((now) => now ?? '')
  const [linkMenu, offerLink] = useContextMenu<string>((link) => <LinkItems at={at} link={link} />)
  const host = useEffectEvent((): ConstructorParameters<typeof Screen>[3] => ({
    ready: () => setReady(true), ended: (success) => onEnded?.(success), copyMode: setCopyState, copied: () => settings.copied_toast && setFlash(t('term.copied')),
    openLink: (link) => void openLink(at, link), offerLink: (link, event) => offerLink(event as unknown as MouseEvent, link), found: (total, current, done) => setFound({ total, current, done }), find,
    focused: (focused) => {
      setHasKeyboard(focused)
      if (focused) onFocus?.()
    }
  }))
  useEffect(() => {
    // Every call reads what the component has then.
    const now = new Proxy({} as ReturnType<typeof host>, { get: (_, name) => host()[name as 'find'] })
    const made = (screen.current = new Screen(box.current!, at, settings, now))
    return () => {
      screen.current = null
      made.dispose()
    }
    // Another terminal is another component (its `key`); settings are followed below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => screen.current?.dress(settings), [settings])
  useEffect(() => {
    // A question over the page keeps the keyboard.
    if (focus && !document.querySelector('dialog:modal')) screen.current?.focus()
  }, [focus])

  const [zoom, setZoom] = useState(settings.zoom)
  if (zoom !== settings.zoom) {
    setZoom(settings.zoom)
    if (hasKeyboard) setFlash(t('term.size', { n: Math.round(settings.zoom * 100) }))
  }
  useEffect(() => {
    if (!flash) return
    const timer = window.setTimeout(() => setFlash(null), FLASH_MS)
    return () => window.clearTimeout(timer)
  }, [flash])

  useCommand('view.find', find, hasKeyboard)
  useCommand('terminal.copyMode', () => screen.current?.toggleCopyMode(), hasKeyboard)
  const search = (next: string): void => {
    setWords(next)
    if (!next) setFound(NOTHING)
    screen.current?.search(next)
  }
  const endFind = (): void => {
    search('')
    setWords(null)
    screen.current?.focus()
  }

  const [contextMenu, openMenu] = useContextMenu<string | null>((link) => screen.current && (
    <TerminalMenu
      at={at} screen={screen.current} link={link} toProgram={toProgram} onPaste={paste.fromClipboard} onFind={find}
      onToProgram={(on) => {
        rightClicks.set(id, on)
        setToProgram(on)
      }}
    >{menu}</TerminalMenu>
  ))
  /** A program that follows the mouse gets the right button too, if the user wants that. Shift is always the menu. */
  const programs = (event: MouseEvent): boolean => toProgram && !event.shiftKey && screen.current?.terminal.modes.mouseTrackingMode !== 'none'
  const pressed = (event: MouseEvent): void => {
    if (event.button !== 2 || programs(event)) return
    event.stopPropagation()
    // The browser would take the keyboard away again: nothing under the pointer can have it.
    event.preventDefault()
    screen.current?.focus()
  }
  const context = (event: MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    if (!programs(event)) void screen.current?.linkAt(event).then((link) => openMenu(event, link))
  }
  const drag = (event: DragEvent): void => {
    const { types } = event.dataTransfer
    if (!types.includes('Files') && !types.includes('text/plain')) return
    event.preventDefault()
    setDropping(true)
  }

  const top = screen.current?.matchRow() ?? null
  return (
    <div
      className={styles.terminal} role="group" aria-label={name} data-testid="terminal" data-ready={ready || undefined}
      onDragEnter={drag} onDragOver={drag} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false) }}
      onDrop={(event) => {
        event.preventDefault()
        setDropping(false)
        paste.take(event.dataTransfer)
        screen.current?.focus()
      }}
    >
      <div
        ref={box} className={styles.screen} onMouseDownCapture={pressed} onContextMenuCapture={context}
        onPasteCapture={(event) => {
          event.preventDefault()
          event.stopPropagation()
          paste.take(event.clipboardData)
        }}
        onCopyCapture={(event) => {
          event.preventDefault()
          event.stopPropagation()
          screen.current?.copy(true)
        }}
      />
      {!ready && waiting && <div className={styles.wait}>{waiting}</div>}
      {words !== null && <FindBar words={words} found={found} low={top !== null && top < 3} onChange={search} onStep={(older) => void screen.current?.step(older)} onClose={endFind} />}
      {copyState && <Leaving className={styles.hint} role="status">{t(copyState === 'selecting' ? 'term.copy_mode_selecting' : 'term.copy_mode_hint')}</Leaving>}
      {flash && !copyState && <Leaving className={cx(styles.hint, styles.copied)} role="status">{flash}</Leaving>}
      {dropping && <Leaving className={styles.drop}>{t('term.drop')}</Leaving>}
      {paste.question}
      {contextMenu}
      {linkMenu}
    </div>
  )
}
