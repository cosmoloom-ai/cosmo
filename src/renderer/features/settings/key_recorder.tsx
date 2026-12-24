import { useEffect, useState } from 'react'
import { type Chord, chordOfPress, pressId, showChord } from '../../../shared/chord'
import { IconButton } from '../../kit/button'
import { Kbd } from '../../kit/text'
import { MAC, recordKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import styles from './shortcuts.module.css'

/** Keys that are not typed (Enter, arrows, Tab…) are needed in every field and list, so they need a modifier too; F1 to F24 do not. */
const usable = (chord: Chord): boolean => chord.primary || chord.ctrl || chord.alt || chord.cmd || /^f\d+$/.test(chord.key)

interface KeysProps {
  /** What the keys do, for a screen reader. */
  name: string
  /** Null: there are none yet. */
  chord: Chord | null
  /** Shown while there are none. */
  empty?: string
  onChange: (chord: Chord) => void
  onRemove?: () => void
  /** Records from the start; told when that ends without keys. */
  recording?: boolean
  onCancel?: () => void
}

/** Keys that are changed by pressing them and then the new ones. Escape, or a press anywhere else, leaves them as they are. */
export function Keys({ name, chord, empty, onChange, onRemove, recording: started = false, onCancel }: KeysProps) {
  const [recording, setRecording] = useState(started)
  const [refused, setRefused] = useState(false)
  const end = (): void => {
    setRecording(false)
    setRefused(false)
    onCancel?.()
  }
  useEffect(() => {
    if (!recording) return
    return recordKeys((event) => {
      if (event.key === 'Escape') return end()
      // A modifier alone: the key is still to come.
      if (event.repeat || !pressId(event)) return
      const pressed = chordOfPress(event, MAC)
      if (!pressed || !usable(pressed)) return setRefused(true)
      setRecording(false)
      setRefused(false)
      onChange(pressed)
    })
  })
  return (
    <span className={styles.keys} data-recording={recording || undefined}>
      <button type="button" data-wave autoFocus={started} aria-label={`${name}: ${chord ? showChord(chord, MAC) : (empty ?? '')}`} onClick={() => setRecording(true)} onBlur={() => recording && end()}>
        {recording ? <em role="status">{refused ? t('keys.need_modifier', { keys: MAC ? '⌘, ⌃, ⌥' : 'Ctrl, Alt' }) : t('keys.press')}</em> : chord ? <Kbd>{showChord(chord, MAC)}</Kbd> : <span className="dim">{empty}</span>}
      </button>
      {onRemove && !recording && <IconButton icon="x" size={16} iconSize={10} tip={t('keys.remove')} onClick={onRemove} />}
    </span>
  )
}
