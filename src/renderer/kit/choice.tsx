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
  const box = useSliding(value)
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

/** The mark of the choice slides from the last one to the new one. */
function useSliding(value: string) {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef<{ left: number; top: number; width: number } | null>(null)
  useLayoutEffect(() => {
    const on = box.current!.querySelector<HTMLElement>("[aria-checked='true']")
    const was = last.current
    last.current = on && { left: on.offsetLeft, top: on.offsetTop, width: on.offsetWidth }
    if (!on || !was || was.top !== on.offsetTop || was.left === on.offsetLeft || !isMoving()) return
    on.animate([{ transform: `translateX(${was.left - on.offsetLeft}px) scaleX(${was.width / on.offsetWidth})` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(0.215, 0.61, 0.355, 1)', pseudoElement: '::before' })
  }, [value])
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
