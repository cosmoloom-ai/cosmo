import type { ComponentProps, CSSProperties, KeyboardEvent, ReactNode } from 'react'
import { cx } from './cx'
import styles from './field.module.css'
import { Icon, type IconName } from './icon'

interface Keys {
  /** Enter (not while an input method composes a word). */
  onEnter?: (event: KeyboardEvent) => void
  /** Escape; it then goes no further (the dialog around it stays). */
  onEscape?: () => void
}

function handleKeys(event: KeyboardEvent, { onEnter, onEscape }: Keys): void {
  if (event.nativeEvent.isComposing) return
  if (event.key === 'Enter' && onEnter) {
    event.preventDefault()
    onEnter(event)
  } else if (event.key === 'Escape' && onEscape) {
    event.preventDefault()
    event.stopPropagation()
    onEscape()
  }
}

interface FieldProps extends Omit<ComponentProps<'input'>, 'onChange' | 'value' | 'size'>, Keys {
  value: string
  onChange: (value: string) => void
  icon?: IconName
  small?: boolean
  /** Text only, without the box. */
  bare?: boolean
  invalid?: boolean
  /** After the text: a unit, a button. */
  end?: ReactNode
}

export function Field({ value, onChange, icon, small, bare, invalid, end, onEnter, onEscape, onKeyDown, className, style, ...rest }: FieldProps) {
  return (
    <span className={cx(styles.box, small && styles.small, bare && styles.bare, className)} style={style} data-invalid={invalid || undefined}>
      {icon && <Icon name={icon} size={13} />}
      <input
        className={styles.input} value={value} spellCheck={false} {...rest} onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          if (!event.defaultPrevented) handleKeys(event, { onEnter, onEscape })
        }}
      />
      {end}
    </span>
  )
}

interface TextAreaProps extends Omit<ComponentProps<'textarea'>, 'onChange' | 'value' | 'rows'>, Keys {
  value: string
  onChange: (value: string) => void
  rows?: number
  maxRows?: number
  bare?: boolean
}

/** Several lines. With `onEnter`, Enter sends and Shift+Enter makes a new line. */
export function TextArea({ value, onChange, rows = 3, maxRows = Math.max(rows, 12), bare, onEnter, onEscape, onKeyDown, className, style, ...rest }: TextAreaProps) {
  return (
    <textarea
      className={cx(styles.area, bare && styles.bare, className)} value={value} spellCheck={false} {...rest} style={{ '--rows': rows, '--max-rows': maxRows, ...style } as CSSProperties}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (!event.defaultPrevented) handleKeys(event, { onEnter: event.shiftKey ? undefined : onEnter, onEscape })
      }}
    />
  )
}

/** A control under its label, with a hint or what is wrong with it. */
export function Labelled({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return (
    <label className={styles.labelled}>
      <span className={styles.label}>{label}</span>
      {children}
      {error ? <span role="alert" className={styles.error}>{error}</span> : hint && <span className={styles.hint}>{hint}</span>}
    </label>
  )
}
