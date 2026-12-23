import { type ReactNode, useLayoutEffect, useRef } from 'react'
import styles from './choice.module.css'
import { cx } from './cx'
import { isMoving } from './leave'
import { Icon, type IconName } from './icon'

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

/** Where the mark of a choice stands, or how far it has come. */
interface Mark { at: number; top: number; left: number; width: number; slide?: Animation }

/** Each view of a page draws its own head, and with it the switch between the views: the next one goes on where the last one was. By their labels. */
const left = new Map<string, { mark: Mark; hadFocus: boolean }>()

/** A mark that is asked while it slides is somewhere on its way. */
function placeOf({ slide, ...mark }: Mark): Mark {
  const effect = slide?.effect as KeyframeEffect | null | undefined
  const rest = 1 - (effect?.getComputedTiming().progress ?? 1)
  if (!effect || !rest) return mark
  const [x, scale] = String(effect.getKeyframes()[0]!.transform).match(/-?[\d.]+/g)!.map(Number) as [number, number]
  return { ...mark, left: mark.left + x * rest, width: mark.width * (1 + (scale - 1) * rest) }
}

/** What the page shows next comes from the left (-1) or the right (1); all that is opened after that just appears. */
function comeFrom(page: HTMLElement | null | undefined, way: number): void {
  if (!page) return
  page.style.setProperty('--way', String(way))
  const ended = ({ animationName }: AnimationEvent): void => {
    if (animationName !== 'arrive') return
    page.style.removeProperty('--way')
    page.removeEventListener('animationend', ended)
  }
  page.addEventListener('animationend', ended)
}

/** The mark of the choice slides from the last one to the new one. In the head of a page, what was chosen comes from the same side. */
function useSliding(value: string, label?: string) {
  const box = useRef<HTMLDivElement>(null)
  const mark = useRef<Mark | null>(null)
  useLayoutEffect(() => {
    const items = [...box.current!.children] as HTMLElement[]
    const at = items.findIndex((item) => item.ariaChecked === 'true')
    const on = items[at]
    const before = mark.current || !label ? undefined : left.get(label)
    const was = mark.current ? placeOf(mark.current) : before?.mark
    mark.current = on ? { at, top: on.offsetTop, left: on.offsetLeft, width: on.offsetWidth } : null
    if (!on || !was) return
    if (before?.hadFocus) on.focus({ preventScroll: true })
    if (was.at !== at) comeFrom(box.current!.closest('main > header')?.parentElement, Math.sign(at - was.at))
    // In a narrow window a menu stands for it, and it has no place.
    if (was.top !== on.offsetTop || was.left === on.offsetLeft || !on.offsetWidth || !isMoving()) return
    mark.current!.slide = on.animate(
      [{ transform: `translateX(${(was.left - on.offsetLeft).toFixed(2)}px) scaleX(${(was.width / on.offsetWidth).toFixed(4)})` }, { transform: 'translateX(0px) scaleX(1)' }],
      { duration: 200, easing: 'cubic-bezier(0.215, 0.61, 0.355, 1)', pseudoElement: '::before' }
    )
  }, [value, label])
  useLayoutEffect(() => {
    const element = box.current!
    return () => {
      if (!label || !mark.current) return
      const mine = { mark: placeOf(mark.current), hadFocus: element.contains(document.activeElement) }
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
