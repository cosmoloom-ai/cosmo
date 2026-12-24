import { cloneElement, createContext, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactElement, type ReactNode, type ToggleEvent, use, useCallback, useId, useMemo, useRef, useState } from 'react'
import { cx } from './cx'
import { Icon, type IconName } from './icon'
import { leave } from './leave'
import styles from './menu.module.css'

type Close = () => void
/** Closes the menu an item is in, with every menu around it. */
const CloseMenu = createContext<Close>(() => {})
/** For content of its own in a menu with the role `dialog`. */
export const useCloseMenu = (): Close => use(CloseMenu)

interface Placement {
  align?: 'start' | 'end'
  side?: 'top' | 'bottom' | 'right'
}

/** Menus keep this far from the window's edges. */
const EDGE = 8

/** Arrow keys, Home, End and the first letter move between the items of a menu. */
function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  if ((event.target as HTMLElement).tagName === 'INPUT' && event.key !== 'ArrowDown') return
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:enabled')].filter((item) => item.closest('[popover]') === event.currentTarget)
  const at = items.indexOf(document.activeElement as HTMLElement)
  const letter = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey ? event.key.toLocaleLowerCase() : null
  const next = event.key === 'ArrowDown' ? items[(at + 1) % items.length]
    : event.key === 'ArrowUp' ? items[(at - 1 + items.length) % items.length]
    : event.key === 'Home' ? items[0]
    : event.key === 'End' ? items.at(-1)
    : letter ? [...items.slice(at + 1), ...items.slice(0, at + 1)].find((item) => item.textContent?.trim().toLocaleLowerCase().startsWith(letter)) : undefined
  if (!next) return
  event.preventDefault()
  event.stopPropagation()
  next.focus()
}

const EXPANDED = ':popover-open'

interface PanelProps extends Placement {
  id?: string
  className?: string
  style?: CSSProperties
  /** `menu` for items to pick; `dialog` for a small form. */
  role?: 'menu' | 'dialog'
  ref?: (menu: HTMLDivElement) => void
  onOpenChange: (open: boolean) => void
  /** Drawn only while it is open. */
  children: ReactNode
}

/** The box of every menu: the browser's own popover, so it lies over everything and closes on Escape or a press outside. */
function Panel({ id, className, style, align, side, role = 'menu', ref, onOpenChange, children }: PanelProps) {
  const element = useRef<HTMLDivElement>(null)
  /** Who had the keyboard before it opened. */
  const owner = useRef<Element>(null)
  const parent = use(CloseMenu)
  const close = useCallback(() => {
    element.current?.hidePopover()
    parent()
  }, [parent])
  const attach = (menu: HTMLDivElement | null): void => {
    element.current = menu
    if (menu) ref?.(menu)
  }
  /** What had the keyboard in the menu is gone before the browser could give it back; a menu at the pointer is gone itself. */
  const giveBack = (): void => {
    if (document.activeElement === document.body) (owner.current as HTMLElement | null)?.focus()
  }
  const toggled = (event: ToggleEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return
    if (event.newState === 'open') owner.current = document.activeElement
    else {
      leave(event.currentTarget)
      setTimeout(giveBack)
    }
    onOpenChange(event.newState === 'open')
  }
  // It is not to be seen before this, so `autoFocus` comes too early. A menu beside another one opens on hover, too.
  const shown = (event: ToggleEvent<HTMLDivElement>): void => {
    const menu = event.currentTarget
    if (event.target !== menu || event.newState !== 'open' || (side === 'right' && role === 'menu') || menu.contains(document.activeElement)) return
    ;(menu.querySelector<HTMLElement>('input, textarea') ?? menu.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ?? menu).focus()
  }
  // Escape closes the menu, and not also what lies under it.
  const pressed = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') event.stopPropagation()
    else if (role === 'menu') moveFocus(event)
  }
  return (
    <div
      ref={attach} id={id} popover="auto" role={role} tabIndex={-1} className={cx(styles.menu, (align || side) && styles.anchored, className)} style={style}
      data-align={align} data-side={side} onBeforeToggle={toggled} onToggle={shown} onKeyDown={pressed}
    >
      <CloseMenu value={close}>{children}</CloseMenu>
    </div>
  )
}

/** The CSS name that ties a menu to its trigger. */
const anchorName = (id: string): string => `--menu${id.replace(/[^\w-]/g, '')}`

interface MenuProps extends Placement {
  /** The button that opens it. */
  trigger: ReactElement<{ popoverTarget?: string; style?: CSSProperties; 'aria-haspopup'?: 'menu' | 'dialog'; 'aria-expanded'?: boolean }>
  children: ReactNode
  className?: string
  style?: CSSProperties
  role?: 'menu' | 'dialog'
  onOpenChange?: (open: boolean) => void
}

/** A menu (or a small form) under its trigger; over it when there is no room. */
export function Menu({ trigger, children, style, align = 'start', side = 'bottom', role = 'menu', onOpenChange, className }: MenuProps) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const change = (next: boolean): void => {
    setOpen(next)
    onOpenChange?.(next)
  }
  const anchor = anchorName(id)
  return (
    <>
      {cloneElement(trigger, { popoverTarget: id, 'aria-haspopup': role, 'aria-expanded': open, style: { ...trigger.props.style, anchorName: anchor } })}
      <Panel id={id} role={role} align={align} side={side} className={className} style={{ ...style, positionAnchor: anchor }} onOpenChange={change}>{open && children}</Panel>
    </>
  )
}

/** A menu at the pointer: draw the first value, give the second to `onContextMenu` (with what was clicked). */
export function useContextMenu<T = void>(content: (target: T) => ReactNode): [ReactNode, (event: MouseEvent, target: T) => void] {
  const [at, setAt] = useState<{ x: number; y: number; target: T } | null>(null)
  const open = useCallback((event: MouseEvent, target: T) => {
    event.preventDefault()
    event.stopPropagation()
    setAt({ x: event.clientX, y: event.clientY, target })
  }, [])
  const place = (menu: HTMLDivElement): void => {
    if (!at || menu.matches(EXPANDED)) return
    menu.showPopover()
    const { width, height } = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(EDGE, Math.min(at.x, innerWidth - width - EDGE))}px`
    menu.style.top = `${Math.max(EDGE, at.y + height + EDGE <= innerHeight ? at.y : at.y - height)}px`
    menu.focus()
  }
  const menu = at && <Panel key={`${at.x} ${at.y}`} ref={place} style={{ margin: 0 }} onOpenChange={(isOpen) => { if (!isOpen) setAt(null) }}>{content(at.target)}</Panel>
  return [menu, open]
}

interface ItemProps {
  icon?: IconName
  /** Something else than an icon in front (an agent's logo). */
  lead?: ReactNode
  /** A line under the label. */
  hint?: string
  /** At the end: a key, a count. */
  trail?: ReactNode
  /** For a choice: whether it is the one. */
  checked?: boolean
  danger?: boolean
  disabled?: boolean
  /** Stay open after a click (check lists). */
  keepOpen?: boolean
  onClick?: () => void
  children: ReactNode
}

export function MenuItem({ icon, lead, hint, trail, checked, danger, disabled, keepOpen, onClick, children }: ItemProps) {
  const close = use(CloseMenu)
  const pick = (): void => {
    if (!keepOpen) close()
    onClick?.()
  }
  return (
    <button type="button" role={checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={checked} disabled={disabled} data-danger={danger || undefined} className={styles.item} onClick={pick}>
      {lead ?? (icon && <Icon name={icon} />)}
      <span className={styles.label}>{children}{hint && <small className={styles.hint}>{hint}</small>}</span>
      {trail && <span className={styles.trail}>{trail}</span>}
      {checked && <Icon name="check" size={13} className={styles.check} />}
    </button>
  )
}

export const MenuTitle = ({ children }: { children: ReactNode }) => <div className={styles.title}>{children}</div>
export const MenuLine = () => <div role="separator" className={styles.line} />

/** An item that opens another menu beside it, on hover, click or the right arrow. */
export function SubMenu({ icon, label, children }: { icon?: IconName; label: string; children: ReactNode }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const panel = (): HTMLElement | null => document.getElementById(id)
  const show = (): void => {
    if (!panel()?.matches(EXPANDED)) panel()?.showPopover()
  }
  const leave = (event: PointerEvent): void => {
    // It can also be the window itself, which is no node.
    const to = event.relatedTarget
    if (!(to instanceof Node && event.currentTarget.contains(to))) panel()?.hidePopover()
  }
  const openByKey = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowRight') return
    event.preventDefault()
    show()
    requestAnimationFrame(() => panel()?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus())
  }
  const anchor = anchorName(id)
  return (
    <div role="presentation" onPointerEnter={show} onPointerLeave={leave}>
      <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open} className={styles.item} style={{ anchorName: anchor }} onClick={show} onKeyDown={openByKey}>
        {icon && <Icon name={icon} />}
        <span className={styles.label}>{label}</span>
        <Icon name="chevron-right" size={12} />
      </button>
      <Panel id={id} side="right" style={{ positionAnchor: anchor }} onOpenChange={setOpen}>{open && children}</Panel>
    </div>
  )
}

export interface Option<T extends string> {
  value: T
  label: string
  hint?: string
  icon?: IconName
  lead?: ReactNode
  disabled?: boolean
}

interface SelectProps<T extends string> {
  /** What is chosen here, for screen readers. */
  name: string
  value: T | null
  options: readonly Option<T>[]
  onChange: (value: T) => void
  placeholder?: string
  /** A field to filter by; on its own for long lists. */
  filter?: boolean
  disabled?: boolean
  /** Text only, without the box: in a row of choices (under a message, in a dialog's foot). */
  bare?: boolean
  className?: string
}

/** From how many items on a menu has a field to filter by. */
export const FILTER_FROM = 12

/** The field at the top of a long menu; Down goes from it to the items. */
export const MenuFilter = ({ name, placeholder, value, onChange }: { name: string; placeholder?: string; value: string; onChange: (value: string) => void }) => (
  <input className={styles.filter} aria-label={name} placeholder={placeholder} value={value} onChange={(event) => onChange(event.target.value)} />
)

export function Select<T extends string>({ name, value, options, onChange, placeholder, filter = options.length > FILTER_FROM, disabled, bare, className }: SelectProps<T>) {
  const [query, setQuery] = useState('')
  const chosen = options.find((option) => option.value === value)
  const shown = useMemo(() => {
    const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
    return words.length ? options.filter((option) => words.every((word) => `${option.label} ${option.hint ?? ''}`.toLocaleLowerCase().includes(word))) : options
  }, [options, query])
  return (
    <Menu
      onOpenChange={() => setQuery('')} style={{ minWidth: 'anchor-size(width)' }}
      trigger={
        <button type="button" aria-label={name} disabled={disabled} className={cx(styles.select, bare && styles.plain, className)}>
          {chosen?.lead ?? (chosen?.icon && <Icon name={chosen.icon} />)}
          <span className={styles.label}>{chosen?.label ?? <span className="dim">{placeholder ?? value}</span>}</span>
          <Icon name="chevron-down" size={12} />
        </button>
      }
    >
      {filter && <MenuFilter name={name} placeholder={placeholder} value={query} onChange={setQuery} />}
      {shown.map((option) => (
        <MenuItem key={option.value} icon={option.icon} lead={option.lead} hint={option.hint} checked={option.value === value} disabled={option.disabled} onClick={() => onChange(option.value)}>{option.label}</MenuItem>
      ))}
    </Menu>
  )
}
