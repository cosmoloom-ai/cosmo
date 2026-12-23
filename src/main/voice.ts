import * as voice from '../core/voice'
import { hasEngine } from '../core/voice/engine'
import { Emitter } from '../core/util/emitter'
import { isVoiceModel, VOICE_MODELS, type VoiceModelId, type VoiceState } from '../shared/voice'
import type { Messages } from './messages'
import type { PrefsFile } from './prefs_file'
import { text, why } from './text'

/** Dictation's models and the work of turning speech into text. Nothing of it is in memory between two dictations. */
export class Voice extends Emitter<{ change: void }> {
  private readonly loading = new Map<VoiceModelId, { stop: AbortController; part: number }>()
  private writing: AbortController | null = null

  constructor(
    private readonly prefs: PrefsFile,
    private readonly messages: Messages
  ) {
    super()
  }

  state = (): VoiceState => ({
    dir: voice.modelsDir(),
    engine: hasEngine(),
    models: VOICE_MODELS.map(({ id }) => ({ id, installed: voice.isInstalled(id), part: this.loading.get(id)?.part ?? null }))
  })

  /** Starts loading a model. It is used from then on, unless the chosen one can be used already. */
  download(id: VoiceModelId): void {
    if (this.loading.has(id) || voice.isInstalled(id)) return
    const load = { stop: new AbortController(), part: 0 }
    this.loading.set(id, load)
    this.emit('change')
    const progress = (part: number): void => {
      const percent = Math.floor(part * 100)
      if (percent === Math.floor(load.part * 100)) return
      load.part = part
      this.emit('change')
    }
    void voice.download(id, { signal: load.stop.signal, progress }).then(
      () => {
        const chosen = this.prefs.get().voice.model
        if (!isVoiceModel(chosen) || !voice.isInstalled(chosen)) this.prefs.set({ voice: { model: id } })
        this.messages.tell({ title: text('voice.downloaded'), tone: 'ok' })
      },
      (e: unknown) => {
        if (!load.stop.signal.aborted) this.messages.tell({ title: text('voice.download_failed'), detail: why(e), tone: 'err' })
      }
    ).finally(() => {
      this.loading.delete(id)
      this.emit('change')
    })
  }

  cancelDownload(id: VoiceModelId): void {
    this.loading.get(id)?.stop.abort()
  }

  remove(id: VoiceModelId): void {
    if (this.writing) throw new Error(text('voice.busy'))
    voice.remove(id)
    this.emit('change')
  }

  /** The words in a recording. One is worked out at a time: the window records only one. */
  async transcribe(samples: Uint8Array): Promise<string> {
    this.writing?.abort()
    const writing = (this.writing = new AbortController())
    const { model, language } = this.prefs.get().voice
    try {
      return await voice.transcribe(samples, { model: isVoiceModel(model) ? model : 'base', language, signal: writing.signal })
    } finally {
      if (this.writing === writing) this.writing = null
    }
  }

  cancel(): void {
    this.writing?.abort()
  }

  close(): void {
    this.cancel()
    for (const { stop } of this.loading.values()) stop.abort()
  }
}
