import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LONGEST_SECONDS } from '../../../shared/voice'
import { IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { useLeave } from '../../kit/leave'
import { useCommand } from '../../lib/commands'
import { t, useLocale } from '../../lib/i18n'
import { cancelDictation, dictateByKey, followSound, toggleDictation, useDictation } from './dictation'
import styles from './voice.module.css'

/** Dictation for every text field of a window: its key, and what shows that Cosmo listens. */
export function VoiceLayer() {
  useCommand('voice.dictate', dictateByKey)
  const { phase, field } = useDictation()
  if (!field || phase === 'idle' || phase === 'starting') return null
  // While a dialog is open the browser lets nobody press what is outside of it.
  return createPortal(<Pill key="pill" field={field} writing={phase === 'writing'} />, field.closest('dialog') ?? document.body)
}

const WAVE = 20
/** From here on the user sees how much time is left. */
const LATE_SECONDS = LONGEST_SECONDS - 15

function Pill({ field, writing }: { field: HTMLElement; writing: boolean }) {
  useLocale()
  const pill = useRef<HTMLDivElement>(null)
  useEffect(() => {
    field.style.setProperty('anchor-name', '--dictation')
    // The dialog the field is in may have closed meanwhile.
    if (pill.current?.isConnected) pill.current.showPopover()
    return () => void field.style.removeProperty('anchor-name')
  }, [field])
  return (
    <div ref={useLeave(pill)} popover="manual" role="status" aria-label={t(writing ? 'voice.transcribing' : 'voice.listening')} className={styles.pill}>
      {writing ? <><Icon name="loader-circle" className={styles.busy} />{t('voice.transcribing')}</> : <Listening />}
      <span>
        {!writing && <IconButton icon="check" tip={t('voice.stop')} onClick={() => toggleDictation()} />}
        <IconButton icon="x" tip={`${t('common.cancel')} · Esc`} aria-label={t('common.cancel')} onClick={cancelDictation} />
      </span>
    </div>
  )
}

/** The last second of the voice as a wave, and how long it has been listening. */
function Listening() {
  const wave = useRef<HTMLSpanElement>(null)
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const levels = new Array<number>(WAVE).fill(0)
    return followSound((level, now) => {
      levels.push(level)
      levels.shift()
      levels.forEach((one, i) => ((wave.current!.children[i] as HTMLElement).style.transform = `scaleY(${Math.max(0.12, one)})`))
      setSeconds(Math.floor(now))
    })
  }, [])
  const isLate = seconds >= LATE_SECONDS
  return (
    <>
      <span ref={wave} className={styles.wave} aria-hidden>{Array.from({ length: WAVE }, (_, i) => <i key={i} />)}</span>
      <time data-late={isLate || undefined} data-tip={t('voice.longest')}>{clock(isLate ? LONGEST_SECONDS - seconds : seconds)}</time>
    </>
  )
}

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
