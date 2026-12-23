import { useEffect, useState } from 'react'
import type { NoticePrefs, ToastPosition } from '../../../../shared/prefs'
import type { SoundKind } from '../../../../shared/settings'
import { IconButton } from '../../../kit/button'
import { Segments, Switch } from '../../../kit/choice'
import { Setting, SettingGroup, Slider, SwitchSetting } from '../../../kit/setting'
import { AgentGlyph } from '../../../kit/status'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { currentPrefs, setPrefs, usePrefs } from '../../../lib/prefs'
import { playSound } from '../../../lib/sound'
import { SettingsPage } from '../page'
import { setPref } from '../values'
import styles from './notifications.module.css'

const DELAYS = [0, 1000, 2000, 5000]
const PLACES: readonly ToastPosition[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
const FILES = { done: 'sound_done', request: 'sound_request' } as const

const set = (notices: Partial<NoticePrefs>): void => setPref({ notices })

export default function Notifications() {
  const { notify, sound, notices } = usePrefs((prefs) => prefs)
  const none = !notify && !sound
  return (
    <SettingsPage intro={t('notify.intro')}>
      <SettingGroup title={t('notify.when')}>
        {(['needs_you', 'finished', 'errors'] as const).map((kind) => <SwitchSetting key={kind} name={`notify.${kind}`} disabled={none} on={notices[kind]} onChange={(on) => set({ [kind]: on })} />)}
      </SettingGroup>

      <SettingGroup title={t('notify.popups')}>
        <SwitchSetting name="settings.notify" on={notify} onChange={(on) => setPref({ notify: on })} />
        <Setting name="notify.delay" hint={t('notify.delay_hint')}>
          <Segments label={t('notify.delay')} value={String(notices.delay_ms)} onChange={(ms) => set({ delay_ms: Number(ms) })} items={DELAYS.map((ms) => ({ value: String(ms), disabled: !notify, label: ms ? t('notify.seconds', { n: ms / 1000 }) : t('notify.at_once') }))} />
        </Setting>
        <Setting name="notify.position"><Corner value={notices.position} disabled={!notify} /></Setting>
      </SettingGroup>

      <SettingGroup title={t('notify.sounds')}>
        <SwitchSetting name="settings.sound" on={sound} onChange={(on) => setPref({ sound: on })} />
        <Setting name="notify.volume"><Slider name={t('notify.volume')} value={notices.volume} onChange={(volume) => set({ volume })} /></Setting>
        <Sound kind="request" notices={notices} />
        <Sound kind="done" notices={notices} />
        <AgentSounds sounds={notices.agent_sounds} disabled={!sound} />
      </SettingGroup>
    </SettingsPage>
  )
}

/** The corner of the screen where popups come up, picked on a small picture of it. */
const Corner = ({ value, disabled }: { value: ToastPosition; disabled: boolean }) => (
  <>
    <span className="dim">{t(`notify.${value.replace('-', '_')}`)}</span>
    <div role="radiogroup" aria-label={t('notify.position')} className={styles.screen}>
      {PLACES.map((place) => {
        const name = t(`notify.${place.replace('-', '_')}`)
        return <button key={place} type="button" role="radio" aria-checked={place === value} aria-label={name} data-tip={name} disabled={disabled} onClick={() => set({ position: place })} />
      })}
    </div>
  </>
)

function Sound({ kind, notices }: { kind: SoundKind; notices: NoticePrefs }) {
  const file = notices[FILES[kind]]
  const play = (): void => void attempt(() => playSound(kind, currentPrefs().notices.volume))
  const choose = (): Promise<void> => attempt(async () => {
    const chosen = await api.settings.chooseSound()
    if (!chosen) return
    await setPrefs({ notices: { [FILES[kind]]: chosen } })
    play()
  }).then(() => {})
  return (
    <Setting name={`notify.sound_${kind}`} hint={file ? file.split(/[\\/]/).at(-1) : t('notify.built_in')}>
      {file && <IconButton icon="rotate-ccw" tip={t('notify.use_built_in')} onClick={() => set({ [FILES[kind]]: null })} />}
      <IconButton icon="folder-open" tip={t('notify.choose_sound')} onClick={choose} />
      <IconButton icon="play" tip={t('notify.test')} onClick={play} />
    </Setting>
  )
}

/** Which agents make a sound: all of them, until one is silenced. */
function AgentSounds({ sounds, disabled }: { sounds: NoticePrefs['agent_sounds']; disabled: boolean }) {
  const [agents, setAgents] = useState<{ kind: string; label: string }[] | null>(null)
  useEffect(() => void attempt(async () => setAgents(await api.settings.installedAgents())), [])
  if (!agents) return null
  return (
    <Setting
      name="notify.agent_sounds" hint={agents.length ? undefined : t('notify.no_agents')}
      below={agents.length > 0 && (
        <ul className={styles.agents}>
          {agents.map(({ kind, label }) => (
            <li key={kind}>
              <AgentGlyph agent={kind} size={16} /><span className="grow">{label}</span>
              <Switch name={t('notify.agent_sound', { agent: label })} disabled={disabled} on={sounds[kind] !== 'off'} onChange={(on) => set({ agent_sounds: { ...sounds, [kind]: on ? 'on' : 'off' } })} />
            </li>
          ))}
        </ul>
      )}
    />
  )
}
