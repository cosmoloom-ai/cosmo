import { isVoiceModel, type MicrophoneAccess, type VoiceModelId, type VoiceState } from '../../shared/voice'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { microphoneAccess, openAccessSettings } from '../system_access'

/** A window names a model; only one of the known ones is a file. */
function known(id: VoiceModelId): VoiceModelId {
  if (!isVoiceModel(id)) throw new Error(`unknown speech model: ${String(id)}`)
  return id
}

/** Dictation: its models, the microphone's permission, and speech into text. */
export const voiceFeature = ({ voice, prefs, sessions }: App) => ({
  call: {
    state: (): VoiceState => voice.state(),
    download: (id: VoiceModelId): void => voice.download(known(id)),
    cancelDownload: (id: VoiceModelId): void => voice.cancelDownload(known(id)),
    remove: (id: VoiceModelId): void => voice.remove(known(id)),
    /** Asks for it the first time. */
    microphone: (): Promise<MicrophoneAccess> => microphoneAccess(),
    openMicrophoneSettings: (): Promise<void> => openAccessSettings('microphone'),
    /** `samples`: 16 bits each, mono, `SAMPLE_RATE` a second. */
    transcribe: (samples: Uint8Array): Promise<string> => voice.transcribe(samples),
    cancel: (): void => voice.cancel()
  },
  live: {
    state: snapshot<'all', VoiceState>(() => voice.state(), (_key, changed) => {
      // The user may come back from installing the speech program.
      const stops = [voice.on('change', changed), prefs.on('change', changed), sessions.on('front', changed)]
      return () => stops.forEach((stop) => stop())
    })
  }
})
