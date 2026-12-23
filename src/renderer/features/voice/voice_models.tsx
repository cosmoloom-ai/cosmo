import { useEffect, useRef, useState } from 'react'
import { VOICE_MODELS, type VoiceModelId } from '../../../shared/voice'
import { Button, IconButton } from '../../kit/button'
import { TextArea } from '../../kit/field'
import { Select } from '../../kit/menu'
import { Setting, SettingGroup } from '../../kit/setting'
import { Note, Tag } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { percent } from '../../lib/format'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { usePrefs } from '../../lib/prefs'
import { setPref } from '../settings/values'
import styles from './voice.module.css'
import { VoiceButton } from './voice_button'

const megabytes = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`

/** Said first on the page where nothing of it can work. */
export function NoVoice() {
  const state = useLive(live.voice.state, 'all')
  return state && !state.engine && <Note>{t('voice.no_engine')}</Note>
}

/** The speech models: which are here, which one is used, and getting or removing one. */
export function VoiceModels() {
  const chosen = usePrefs((prefs) => prefs.voice.model)
  const state = useLive(live.voice.state, 'all')
  return (
    <SettingGroup name="voice.model" hint={state && <span className="selectable">{t('voice.where', { dir: state.dir })}</span>}>
      {VOICE_MODELS.map(({ id, size }) => <Model key={id} id={id} size={size} isChosen={id === chosen} now={state?.models.find((model) => model.id === id)} />)}
    </SettingGroup>
  )
}

function Model({ id, size, isChosen, now }: { id: VoiceModelId; size: number; isChosen: boolean; now?: { installed: boolean; part: number | null } }) {
  const name = t(`voice.model_${id}`)
  return (
    <Setting label={name} hint={t(`voice.model_${id}_hint`)}>
      <div className={styles.model}>
        {now && (now.part !== null ? (
          <>
            <progress value={now.part} aria-label={name} />
            <output>{percent(now.part)}</output>
            <IconButton icon="x" tip={t('voice.cancel_download')} onClick={() => void api.voice.cancelDownload(id)} />
          </>
        ) : now.installed ? (
          <>
            {isChosen ? <Tag>{t('voice.in_use')}</Tag> : <Button small aria-label={`${t('voice.use')}: ${name}`} onClick={() => setPref({ voice: { model: id } })}>{t('voice.use')}</Button>}
            <IconButton icon="trash" tip={t('voice.remove')} aria-label={`${t('voice.remove')}: ${name}`} onClick={() => void attempt(() => api.voice.remove(id))} />
          </>
        ) : <Button small icon="download" aria-label={`${name}: ${t('voice.download', { size: megabytes(size) })}`} onClick={() => void attempt(() => api.voice.download(id))}>{t('voice.download', { size: megabytes(size) })}</Button>)}
      </div>
    </Setting>
  )
}

/** Which microphone. The browser tells their names once the user has allowed one. */
export function MicrophoneSetting() {
  const chosen = usePrefs((prefs) => prefs.voice.microphone)
  const [found, setFound] = useState<readonly MediaDeviceInfo[]>([])
  useEffect(() => {
    const look = (): void => void navigator.mediaDevices.enumerateDevices().then((all) => setFound(all.filter(({ kind, label, deviceId }) => kind === 'audioinput' && label && deviceId !== 'default' && deviceId !== 'communications')))
    look()
    navigator.mediaDevices.addEventListener('devicechange', look)
    return () => navigator.mediaDevices.removeEventListener('devicechange', look)
  }, [])
  const isGone = chosen !== '' && !found.some(({ deviceId }) => deviceId === chosen)
  return (
    <Setting name="voice.microphone" hint={isGone && found.length > 0 ? t('voice.microphone_gone') : undefined}>
      <Select
        name={t('voice.microphone')} value={isGone ? '' : chosen} onChange={(next) => setPref({ voice: { microphone: next } })}
        options={[{ value: '', label: t('voice.microphone_system') }, ...found.map(({ deviceId, label }) => ({ value: deviceId, label }))]}
      />
    </Setting>
  )
}

/** A box to speak into: it asks for the microphone at a time that suits, and shows what comes out. */
export function VoiceTrial() {
  const [text, setText] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    field.current = box.current?.querySelector('textarea') ?? null
  }, [])
  return <Setting name="voice.try" below={<div ref={box} className={styles.try}><TextArea rows={2} value={text} onChange={setText} aria-label={t('voice.try')} placeholder={t('voice.try_hint')} /><VoiceButton field={field} /></div>} />
}
