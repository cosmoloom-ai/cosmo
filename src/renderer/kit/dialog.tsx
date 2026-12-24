import { type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { CommandLayer } from '../lib/commands'
import { t } from '../lib/i18n'
import { Button, IconButton } from './button'
import { cx } from './cx'
import styles from './dialog.module.css'
import { Icon, type IconName } from './icon'
import { useLeave } from './leave'

interface DialogProps {
  onClose: () => void
  /** Header with a close button; without it the content is the whole dialog (the palette). */
  title?: string
  icon?: IconName
  /** Beside the title. */
  extra?: ReactNode
  /** Buttons; give one the class `start` to stand on the left. */
  footer?: ReactNode
  width?: number
  /** Distance from the top (less in a short window); centred without it. */
  top?: number
  /** A press beside it does not close it: it holds work that would be lost. */
  keep?: boolean
  /** It wants an answer: no shortcut opens anything over it. */
  question?: boolean
  /** Whether it goes by itself when something is asked for outside of the window; without it, when it holds no work and asks nothing. */
  yields?: () => boolean
  /** The accessible name when there is no title. */
  name?: string
  /** Keys for its content: heard from the start, while the dialog itself has the keyboard and nothing in it. */
  onKeys?: (event: KeyboardEvent<HTMLElement>) => void
  bodyClass?: string
  className?: string
  children: ReactNode
}

/** The dialogs that are open, the one on top last. */
const useOpen = create<{ dialogs: readonly HTMLDialogElement[] }>(() => ({ dialogs: [] }))
export const useTopDialog = (): HTMLDialogElement | undefined => useOpen(({ dialogs }) => dialogs.at(-1))

/** After this long nobody expects any more that it still happens. */
const WAITS_MS = 60_000
/** Whether each open dialog may go by itself. */
const yielding = new WeakMap<HTMLDialogElement, { current: () => boolean }>()
let wanted: { run: () => void; until: number } | null = null

/** Does what somebody asked for outside of the window once no dialog lies over it: one that holds nothing makes way, any other is the user's to close. */
export function whenFree(run: () => void): void {
  wanted = { run, until: performance.now() + WAITS_MS }
  makeWay()
}
function makeWay(): void {
  if (!wanted) return
  const top = useOpen.getState().dialogs.at(-1)
  if (top) return void (yielding.get(top)!.current() && top.requestClose())
  const { run, until } = wanted
  wanted = null
  if (performance.now() < until) run()
}
// The one that closes is still there at this moment. One that opens meanwhile is the user's, and stays.
useOpen.subscribe(({ dialogs }, last) => void (dialogs.length < last.dialogs.length && setTimeout(makeWay)))

/** Who had the keyboard before each dialog. */
const before = new WeakMap<Element, Element | null>()

/** Gives the keyboard back. When its owner was in a dialog that is gone too, to the one before that. */
function giveBack(owner: Element | null | undefined): void {
  let to = owner
  while (to && !to.isConnected) to = before.get(to.closest('dialog')!)
  if (to instanceof HTMLElement) to.focus()
}

/** A dialog over the window. The browser keeps the keyboard inside it; whoever had it before gets it back. */
export function Dialog({ onClose, title, icon, extra, footer, width = 560, top, keep, question, yields = () => !keep && !question, name, onKeys, bodyClass, className, children }: DialogProps) {
  const element = useLeave<HTMLDialogElement>()
  const label = useId()
  const mayGo = useRef(yields)
  useLayoutEffect(() => {
    mayGo.current = yields
  })
  // Read while it is first drawn: a field with `autoFocus` takes the keyboard before any effect runs.
  const [owner] = useState(() => document.activeElement)
  useEffect(() => {
    const dialog = element.current!
    before.set(dialog, owner)
    yielding.set(dialog, mayGo)
    // The browser would focus the first button (Close). A field that asked for the keyboard keeps it, else the dialog has it.
    const wanted = dialog.contains(document.activeElement) ? (document.activeElement as HTMLElement) : dialog
    dialog.showModal()
    wanted.focus()
    useOpen.setState(({ dialogs }) => ({ dialogs: [...dialogs, dialog] }))
    return () => {
      useOpen.setState(({ dialogs }) => ({ dialogs: dialogs.filter((other) => other !== dialog) }))
      dialog.close()
      giveBack(owner)
    }
  }, [element, owner])
  // A press that starts inside and ends beside it (selecting text) is not a press beside it.
  const pressed = useRef(false)
  const beside = (event: MouseEvent): boolean => {
    if (event.target !== element.current) return false
    const box = element.current.getBoundingClientRect()
    return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom
  }
  return (
    <dialog
      ref={element} tabIndex={-1} aria-labelledby={title ? label : undefined} aria-label={title ? undefined : name} className={cx(styles.dialog, className)} data-top={top === undefined ? undefined : ''} data-question={question ? '' : undefined}
      style={{ '--width': `${width}px`, '--top': `${top}px` } as CSSProperties}
      onCancel={(event) => {
        event.preventDefault()
        if (event.target === event.currentTarget) onClose()
      }}
      // Escape closes the dialog, and not also what lies under it.
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation()
        // What another dialog over this one hears comes here too: React follows its own tree.
        if ((event.target as Element).closest('dialog') === element.current) onKeys?.(event)
      }}
      onMouseDown={(event) => { pressed.current = beside(event) }}
      onClick={(event) => { if (!keep && pressed.current && beside(event)) onClose() }}
    >
      <CommandLayer value="dialog">
        {title && (
          <header className={styles.header}>
            {icon && <Icon name={icon} size={16} />}
            <h2 id={label} className={cx(styles.title, 'cut')}>{title}</h2>
            {extra}
            <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
          </header>
        )}
        {title ? <div className={cx(styles.body, bodyClass)}>{children}</div> : children}
        {footer && <footer className={styles.footer}>{footer}</footer>}
      </CommandLayer>
    </dialog>
  )
}

interface ConfirmProps {
  title: string
  text?: ReactNode
  /** What the button that goes on says. */
  action: string
  /** What the button that leaves everything as it is says; Cancel without it. */
  dismiss?: string
  /** It comes without being asked for: the keyboard is on the button that changes nothing, so a key meant for something else does no harm. */
  careful?: boolean
  danger?: boolean
  /** What it asks about is still being looked at: it cannot be confirmed yet. */
  busy?: boolean
  onConfirm: () => void | Promise<void>
  onClose: () => void
  children?: ReactNode
}

/** Asks before something that cannot be taken back. Stays open, with the reason, when it fails. */
export function Confirm({ title, text, action, dismiss = t('common.cancel'), careful, danger, busy: looking = false, onConfirm, onClose, children }: ConfirmProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(false)
    }
  }
  return (
    <Dialog question title={title} width={440} onClose={onClose} footer={
      <>
        <Button kind="ghost" autoFocus={careful} onClick={onClose}>{dismiss}</Button>
        <Button kind={danger ? 'danger' : 'primary'} disabled={busy || looking} autoFocus={!careful} onClick={go}>{action}</Button>
      </>
    }>
      <div className="col gap12">
        {text && <p>{text}</p>}
        {children}
        {error && <p role="alert" style={{ color: 'var(--err)' }}>{error}</p>}
      </div>
    </Dialog>
  )
}
