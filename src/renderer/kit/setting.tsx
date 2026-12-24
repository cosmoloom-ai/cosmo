import { type ComponentProps, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { percent } from '../lib/format'
import { t } from '../lib/i18n'
import { IconButton } from './button'
import { Switch } from './choice'
import { Field, TextArea } from './field'
import { Fold } from './fold'
import { Icon } from './icon'
import styles from './setting.module.css'

/** Settings that belong together: a title, a line about them, something to press at the right (`action`), and their rows. `name`: as of a `Setting`, for a group that is found as a whole. */
export const SettingGroup = ({ name, title = name && t(name), hint, action, children }: { name?: string; title?: string; hint?: ReactNode; action?: ReactNode; children?: ReactNode }) => (
  <section data-setting={name} className={styles.group}>
    {(title || hint || action) && <header className={styles.head}><div>{title && <h3>{title}</h3>}{hint && <p>{hint}</p>}</div>{action}</header>}
    <div className={styles.rows}>{children}</div>
  </section>
)

interface SettingProps {
  /** The key of its label's text. The search of the settings finds the row by it (`rows` in `sections.ts`). */
  name?: string
  /** For a row of something that has a name of its own (an agent, a server): shown instead of the text of `name`. */
  label?: ReactNode
  /** One line that explains it. */
  hint?: ReactNode
  /** In front: an agent's logo, an icon. */
  lead?: ReactNode
  /** Under both, over the whole width: a list, a longer field, what went wrong. */
  below?: ReactNode
  /** Makes the row a button that opens something, with an arrow at its end. The controls then only show, they are not pressed. */
  onOpen?: () => void
  /** The control, at the right. */
  children?: ReactNode
}

const Words = ({ name, label = name && t(name), hint, lead }: SettingProps) => (
  <div className={styles.label}>{lead}<div className={styles.words}>{label}{hint && <div className={styles.hint}>{hint}</div>}</div></div>
)

/** One setting: what it is at the left, how it is set at the right. */
export function Setting(props: SettingProps) {
  const { name, below, onOpen, children } = props
  if (onOpen) return <button type="button" data-setting={name} className={`${styles.row} ${styles.open}`} onClick={onOpen}><Words {...props} /><div className={styles.control}>{children}<Icon name="chevron-right" /></div></button>
  return <div data-setting={name} className={styles.row}><Words {...props} />{children && <div className={styles.control}>{children}</div>}<Fold open={Boolean(below)} className={styles.below}>{below}</Fold></div>
}

/** A setting that is on or off; a click on its label turns it too. With `onOpen` the label opens what is behind it, and only the switch turns it. */
export function SwitchSetting({ on, onChange, disabled, onOpen, ...words }: Omit<SettingProps, 'children' | 'below'> & { on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  if (onOpen) return <div data-setting={words.name} className={`${styles.row} ${styles.apart}`}><button type="button" className={styles.open} onClick={onOpen}><Words {...words} /></button><Switch on={on} onChange={onChange} disabled={disabled} name={typeof words.label === 'string' ? words.label : words.name && t(words.name)} /></div>
  return <label data-setting={words.name} className={styles.row}><Words {...words} /><Switch on={on} onChange={onChange} disabled={disabled} /></label>
}

interface Saved {
  value: string
  onSave: (value: string) => unknown
}

/** How long a saved text stays while its value comes back; one that was not taken gives way to the value then. */
const BACK_MS = 1000

/** A text that is saved when the keyboard leaves it, when a button is pressed and when its page closes. */
function useSaved({ value, onSave }: Saved): { shown: string; changed: boolean; write: (text: string) => void; save: () => void; undo: () => void } {
  /** What was written and is not saved. */
  const [draft, setDraft] = useState<string | null>(null)
  /** What was saved, until the value follows: without it the text before would show for a moment. */
  const [sent, setSent] = useState<{ text: string; over: string } | null>(null)
  // It followed: what it says from now on counts, also when it goes back because the text was refused.
  if (sent && sent.over !== value) setSent(null)
  const save = (): void => {
    if (draft !== null && draft !== value) {
      onSave(draft)
      setSent({ text: draft, over: value })
    }
    setDraft(null)
  }
  useEffect(() => {
    if (!sent) return
    const timer = setTimeout(() => setSent(null), BACK_MS)
    return () => clearTimeout(timer)
  }, [sent])
  const latest = useRef(save)
  useEffect(() => {
    latest.current = save
  })
  useEffect(() => () => latest.current(), [])
  // A press on a button leaves the keyboard here (`window.tsx`): without this the button would work with the text before.
  const isWaiting = draft !== null
  useEffect(() => {
    if (!isWaiting) return
    const pressed = (event: MouseEvent): void => void ((event.target as Element).closest('button') && latest.current())
    document.addEventListener('mousedown', pressed, true)
    return () => document.removeEventListener('mousedown', pressed, true)
  }, [isWaiting])
  return { shown: draft ?? sent?.text ?? value, changed: draft !== null, write: setDraft, save, undo: () => setDraft(null) }
}

/** One line that is saved with Enter too. Escape puts the saved text back. */
export function SavedField({ value, onSave, ...rest }: Saved & Omit<ComponentProps<typeof Field>, 'value' | 'onChange' | 'onEnter' | 'onEscape' | 'onBlur'>) {
  const { shown, changed, write, save, undo } = useSaved({ value, onSave })
  return <Field {...rest} value={shown} onChange={write} onEnter={save} onEscape={changed ? undo : undefined} onBlur={save} />
}

/** Several lines, saved in the same way; Enter makes a new one. */
export function SavedArea({ value, onSave, ...rest }: Saved & Omit<ComponentProps<typeof TextArea>, 'value' | 'onChange' | 'onEnter' | 'onEscape' | 'onBlur'>) {
  const { shown, changed, write, save, undo } = useSaved({ value, onSave })
  return <TextArea {...rest} value={shown} onChange={write} onEscape={changed ? undo : undefined} onBlur={save} />
}

interface StepperProps {
  name: string
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  step?: number
  /** The value as it is shown (`120%`). */
  show?: (value: number) => string
}

/** A number that goes up and down in steps, with its buttons or the arrow keys. */
export function Stepper({ name, value, onChange, min, max, step = 1, show = String }: StepperProps) {
  const go = (by: number): void => {
    // Without the dust of adding fractions (1.1 + 0.1).
    const next = Number(Math.min(max, Math.max(min, value + by)).toFixed(4))
    if (next !== value) onChange(next)
  }
  const byKey = (event: KeyboardEvent): void => {
    const by = { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step }[event.key]
    if (!by) return
    event.preventDefault()
    go(by)
  }
  return (
    <div role="spinbutton" tabIndex={0} aria-label={name} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} aria-valuetext={show(value)} className={styles.stepper} onKeyDown={byKey}>
      <IconButton icon="minus" tabIndex={-1} tip={t('tset.less')} disabled={value <= min} onClick={() => go(-step)} />
      <output>{show(value)}</output>
      <IconButton icon="plus" tabIndex={-1} tip={t('tset.more')} disabled={value >= max} onClick={() => go(step)} />
    </div>
  )
}

/** A share in percent. It follows the pointer, and is set when that lets go. */
export function Slider({ name, value, onChange }: { name: string; value: number; onChange: (value: number) => void }) {
  const [moved, setMoved] = useState<number | null>(null)
  const shown = moved ?? value
  const set = (): void => {
    if (moved !== null && moved !== value) onChange(moved)
    setMoved(null)
  }
  return (
    <span className={styles.slider}>
      <input type="range" aria-label={name} min={0} max={100} step={5} value={shown} onChange={(event) => setMoved(Number(event.target.value))} onPointerUp={set} onKeyUp={set} onBlur={set} />
      <output>{percent(shown / 100)}</output>
    </span>
  )
}
