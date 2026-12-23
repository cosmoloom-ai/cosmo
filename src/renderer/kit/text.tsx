import type { ComponentProps, ReactNode } from 'react'
import { cx } from './cx'
import { Icon, type IconName } from './icon'
import styles from './text.module.css'

export type Tone = 'neutral' | 'accent' | 'ok' | 'err' | 'info' | 'wait'

/** The small title of a group of rows. */
export const SectionLabel = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cx(styles.section, className)}>{children}</div>
/** Small grey text that wraps. */
export const Muted = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cx(styles.muted, className)}>{children}</div>
/** A version, a command, a path or an id. */
export const Code = ({ children }: { children: ReactNode }) => <code className={styles.code}>{children}</code>
/** A key to press, as it is written on this system. */
export const Kbd = ({ children }: { children: ReactNode }) => <kbd className={styles.kbd}>{children}</kbd>
export const Tag = ({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) => <span className={styles.tag} data-tone={tone}>{children}</span>
/** A tinted message inside a page or a dialog. */
export const Note = ({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) => <div className={styles.note} data-tone={tone}>{children}</div>
export const Count = ({ n, className }: { n: number; className?: string }) => <span className={cx(styles.count, className)}>{n > 99 ? '99+' : n}</span>

/** Text on one line, cut where its row ends; the hover label shows all of it. */
export const Cut = ({ children, className }: { children: string; className?: string }) => <span className={cx('cut', className)} data-tip={children} data-tip-when="cut">{children}</span>

interface ChipProps extends ComponentProps<'button'> {
  icon?: IconName
  outline?: boolean
  tip?: string
}
export const Chip = ({ icon, outline, tip, className, children, ...rest }: ChipProps) => (
  <button type="button" className={cx(styles.chip, outline && styles.outline, className)} data-tip={tip} {...rest}>
    {icon && <Icon name={icon} size={12} />}
    {children}
  </button>
)

/** What stands where nothing is yet: an icon, a line, a hint and something to do. */
export const Empty = ({ icon, title, hint, children }: { icon: IconName; title: string; hint?: string; children?: ReactNode }) => (
  <div className={styles.empty}>
    <Icon name={icon} size={20} />
    <strong>{title}</strong>
    {hint && <Muted>{hint}</Muted>}
    {children}
  </div>
)
