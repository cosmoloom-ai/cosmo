import styles from './text_toggle.module.css'

/** A small switch with letters on it, for how a search compares. */
export const TextToggle = ({ on, label, tip, underlined, onChange }: { on: boolean; label: string; tip: string; underlined?: boolean; onChange: (on: boolean) => void }) => (
  <button type="button" className={styles.toggle} aria-pressed={on} aria-label={tip} data-tip={tip} data-underlined={underlined || undefined} onClick={() => onChange(!on)}>{label}</button>
)
