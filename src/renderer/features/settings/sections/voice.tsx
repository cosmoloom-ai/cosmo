import { VOICE_LANGUAGES } from '../../../../shared/voice'
import { Select } from '../../../kit/menu'
import { Setting, SettingGroup } from '../../../kit/setting'
import { t } from '../../../lib/i18n'
import { usePrefs } from '../../../lib/prefs'
import { MicrophoneSetting, NoVoice, VoiceModels, VoiceTrial } from '../../voice/voice_models'
import { SettingsPage } from '../page'
import { setPref } from '../values'

export default function Voice() {
  const language = usePrefs((prefs) => prefs.voice.language)
  return (
    <SettingsPage intro={t('voice.intro')}>
      <NoVoice />
      <SettingGroup>
        <Setting name="voice.language" hint={language === 'auto' ? t('voice.language_hint') : undefined}>
          <Select name={t('voice.language')} value={language} onChange={(next) => setPref({ voice: { language: next } })} options={[{ value: 'auto', label: t('voice.lang_auto') }, ...VOICE_LANGUAGES.map(([value, label]) => ({ value: value as string, label }))]} />
        </Setting>
        <MicrophoneSetting />
        <VoiceTrial />
      </SettingGroup>
      <VoiceModels />
    </SettingsPage>
  )
}
