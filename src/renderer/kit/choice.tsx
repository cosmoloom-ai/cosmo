import { type ReactNode, useLayoutEffect, useRef } from 'react'
import styles from './choice.module.css'
import { cx } from './cx'
import { Icon, type IconName } from './icon'
import { comeFrom, type Mark, type Place, placeOf, slideTo } from './mark'

export interface Segment<T extends string> {
  value: T
  label?: string
  icon?: IconName
  /** A number after the label. */
  count?: string
  tip?: string
  disabled?: boolean
}

/** One of a few choices, all in view. */
export function Segments<T extends string>({ label, value, items, onChange, className }: { label?: string; value: T; items: readonly Segment<T>[]; onChange: (value: T) => void; className?: string }) {
  const box = useSliding(value, label)
  return (
    <div ref={box} role="radiogroup" aria-label={label} className={cx(styles.segments, className)}>
      {items.map((item) => (
        <button key={item.value} type="button" role="radio" aria-checked={item.value === value} aria-label={[item.label ?? item.tip, item.count].filter(Boolean).join(', ')} data-tip={item.tip} disabled={item.disabled} className={styles.segment} onClick={() => onChange(item.value)}>
          {item.icon && <Icon name={item.icon} size={12} />}
          {item.count ? <><span>{item.label}</span><small>{item.count}</small></> : item.label}
        </button>
      ))}
    </div>
  )
}

/** Each view of a page draws its own head, and with it the switch between the views: the next one goes on where the last one was. By their labels. */
const left = new Map<string, { mark: Place; at: number; hadFocus: boolean }>()

/** The mark of the choice slides from the last one to the new one. In the head of a page, what was chosen comes from the same side. */
function useSliding(value: string, label?: string) {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef<{ mark: Mark; at: number } | null>(null)
  useLayoutEffect(() => {
    const items = [...box.current!.children] as HTMLElement[]
    const at = items.findIndex((item) => item.ariaChecked === 'true')
    const on = items[at]
    const before = last.current || !label ? undefined : left.get(label)
    const was = last.current ? { mark: placeOf(last.current.mark), at: last.current.at } : before
    const place = on && { left: on.offsetLeft, top: on.offsetTop, width: on.offsetWidth, height: on.offsetHeight }
    // In a second line it is simply there. In a narrow window a menu stands for all of them, and they have no place.
    last.current = on && place ? { at, mark: was && was.mark.top === place.top ? slideTo(on, was.mark, place) : place } : null
    if (!on || !was) return
    if (before?.hadFocus) on.focus({ preventScroll: true })
    if (was.at !== at) comeFrom(box.current!.closest('main > header')?.parentElement, { x: Math.sign(at - was.at) })
  }, [value, label])
  useLayoutEffect(() => {
    const element = box.current!
    return () => {
      if (!label || !last.current) return
      const mine = { mark: placeOf(last.current.mark), at: last.current.at, hadFocus: element.contains(document.activeElement) }
      left.set(label, mine)
      // Only for what comes with the same change.
      queueMicrotask(() => { if (left.get(label) === mine) left.delete(label) })
    }
  }, [label])
  return box
}

interface ToggleProps {
  on: boolean
  onChange: (on: boolean) => void
  disabled?: boolean
  /** Shown beside it and part of what clicks; without it give `name`. */
  children?: ReactNode
  name?: string
}

export function Switch({ on, onChange, disabled, children, name }: ToggleProps) {
  const control = <button type="button" role="switch" aria-checked={on} aria-label={name} disabled={disabled} className={styles.switch} onClick={() => onChange(!on)} />
  return children ? <label className={styles.labelled}>{control}{children}</label> : control
}

export function CheckBox({ on, onChange, disabled, children, name, mixed }: ToggleProps & { mixed?: boolean }) {
  const control = (
    <button type="button" role="checkbox" aria-checked={mixed ? 'mixed' : on} aria-label={name} disabled={disabled} className={styles.check} onClick={() => onChange(!on)}>
      {mixed ? <Icon name="minus" size={11} /> : on && <Icon name="check" size={11} />}
    </button>
  )
  return children ? <label className={styles.labelled}>{control}{children}</label> : control
}
