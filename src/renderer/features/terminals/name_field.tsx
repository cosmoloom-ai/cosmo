import { useRef, useState } from 'react'
import styles from './page.module.css'

/** A name given in place: Enter and leaving the field keep it, Escape does not. */
export function NameField({ value, label, onDone }: { value: string; label: string; onDone: (name: string | null) => void }) {
  const [name, setName] = useState(value)
  const over = useRef(false)
  const done = (next: string | null): void => {
    if (over.current) return
    over.current = true
    onDone(next)
  }
  return (
    <input
      autoFocus className={styles.name} value={name} aria-label={label} placeholder={label} spellCheck={false} size={Math.max(name.length, 6)}
      onFocus={(event) => event.target.select()} onChange={(event) => setName(event.target.value)} onBlur={() => done(name)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.key !== 'Enter' && event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        done(event.key === 'Enter' ? name : null)
      }}
    />
  )
}
