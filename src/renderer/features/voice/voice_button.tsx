import { memo, type RefObject, useEffect, useRef } from 'react'
import { IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { useKeys } from '../../lib/commands'
import { t, useLocale } from '../../lib/i18n'
import { followSound, toggleDictation, useDictation } from './dictation'
import styles from './voice.module.css'

/** How far each bar of the meter goes with the voice: the middle ones most. */
const BARS = [0.5, 0.8, 1, 0.8, 0.5]

/** The microphone at a text field: a click listens, the next one writes the words where the cursor is. */
export const VoiceButton = memo(function VoiceButton({ field, size = 28 }: { field: RefObject<HTMLElement | null>; size?: number }) {
  useLocale()
  const keys = useKeys('voice.dictate')
  // The box may be another element by the next render; the one being spoken into is the state's.
  const phase = useDictation((now) => (now.field !== null && now.field === field.current ? now.phase : 'idle'))
  const isTaken = useDictation((now) => now.field !== null) && phase === 'idle'
  if (phase === 'idle' || phase === 'starting') {
    return <IconButton icon="mic" size={size} tip={[t('voice.dictate'), keys].filter(Boolean).join(' · ')} aria-label={t('voice.dictate')} disabled={isTaken || phase === 'starting'} onClick={() => toggleDictation(field.current)} />
  }
  const isWriting = phase === 'writing'
  const label = t(isWriting ? 'voice.transcribing' : 'voice.stop')
  return (
    <IconButton icon="mic" size={size} tip={label} pressed disabled={isWriting} onClick={() => toggleDictation(field.current)}>
      {isWriting ? <Icon name="loader-circle" size={14} className={styles.busy} /> : <Meter />}
    </IconButton>
  )
})

function Meter() {
  const bars = useRef<HTMLSpanElement>(null)
  useEffect(() => followSound((level) => BARS.forEach((share, i) => {
    ;(bars.current?.children[i] as HTMLElement | undefined)?.style.setProperty('transform', `scaleY(${Math.max(0.2, level * share)})`)
  })), [])
  return <span ref={bars} className={styles.meter} aria-hidden>{BARS.map((_, i) => <i key={i} />)}</span>
}
