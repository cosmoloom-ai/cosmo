import type { ComponentProps, ReactNode } from 'react'
import styles from './button.module.css'
import { cx } from './cx'
import { Icon, type IconName } from './icon'

/** `answer`: the user's reply to an agent, the only one in the accent colour. */
export type ButtonKind = 'primary' | 'answer' | 'secondary' | 'ghost' | 'danger'

interface ButtonProps extends ComponentProps<'button'> {
  kind?: ButtonKind
  small?: boolean
  icon?: IconName
  /** Hover label. */
  tip?: string
  children?: ReactNode
}

export function Button({ kind = 'secondary', small, icon, tip, className, children, ...rest }: ButtonProps) {
  return (
    <button type="button" className={cx(styles.button, styles[kind], small && styles.small, className)} data-tip={tip} {...rest}>
      {icon && <Icon name={icon} size={small ? 12 : 14} />}
      {children}
    </button>
  )
}

interface IconButtonProps extends Omit<ComponentProps<'button'>, 'children'> {
  icon: IconName
  /** Says what it does: its hover label and its name for screen readers. */
  tip: string
  size?: number
  iconSize?: number
  /** For a button that stays on. */
  pressed?: boolean
  /** Instead of the icon, for one that moves. */
  children?: ReactNode
}

export function IconButton({ icon, tip, size = 28, iconSize = Math.round(size / 2), pressed, className, style, children, ...rest }: IconButtonProps) {
  return (
    <button type="button" className={cx(styles.icon, className)} data-tip={tip} aria-label={tip} aria-pressed={pressed} style={{ width: size, height: size, ...style }} {...rest}>
      {children ?? <Icon name={icon} size={iconSize} />}
    </button>
  )
}
