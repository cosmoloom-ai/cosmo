/** The speech models dictation can use, the smallest first; `size` in bytes. */
export const VOICE_MODELS = [{ id: 'base', size: 147_951_465 }, { id: 'small', size: 487_601_967 }, { id: 'turbo', size: 574_041_195 }] as const

export type VoiceModelId = (typeof VOICE_MODELS)[number]['id']
export const isVoiceModel = (id: string): id is VoiceModelId => VOICE_MODELS.some((model) => model.id === id)

/** The languages that can be named instead of being heard, with their own names. */
export const VOICE_LANGUAGES = [
  ['en', 'English'], ['tr', 'Türkçe'], ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español'], ['it', 'Italiano'], ['pt', 'Português'], ['nl', 'Nederlands'], ['pl', 'Polski'],
  ['ru', 'Русский'], ['uk', 'Українська'], ['ar', 'العربية'], ['zh', '中文'], ['ja', '日本語'], ['ko', '한국어']
] as const

/** What dictation has to work with on this computer. */
export interface VoiceState {
  /** Where the models are kept. */
  dir: string
  /** Speech can be turned into text on this system. */
  engine: boolean
  models: { id: VoiceModelId; installed: boolean; /** Being downloaded: how much is there, from 0 to 1. */ part: number | null }[]
}

/** May Cosmo listen? `denied`: the user said no, or the computer's owner does not allow it; only the system's settings change that. */
export type MicrophoneAccess = 'granted' | 'denied'

/** What the speech models read: mono, this many samples a second. */
export const SAMPLE_RATE = 16_000
/** A dictation ends by itself after this long; what was said until then is kept. */
export const LONGEST_SECONDS = 120

/** Shorter than this nobody said anything: the key was touched. */
const SHORTEST_SECONDS = 0.25
/** Exact zeros for this long are no quiet room: the system gives the app no sound. */
const DEAD_SECONDS = 0.5
const QUIET = 1e-4

/** What a recording holds, before anything is worked out from it. */
export function heardIn(samples: Float32Array): 'speech' | 'nothing' | 'dead' {
  if (samples.length < SHORTEST_SECONDS * SAMPLE_RATE) return 'nothing'
  let loudest = 0
  for (const sample of samples) loudest = Math.max(loudest, Math.abs(sample))
  if (loudest === 0 && samples.length >= DEAD_SECONDS * SAMPLE_RATE) return 'dead'
  return loudest < QUIET ? 'nothing' : 'speech'
}

/** The words with the spaces they need between what stands before and after them. */
export function spaced(before: string, words: string, after: string): string {
  const lead = before === '' || /[\s([{"'“‘/@#-]$/u.test(before) ? '' : ' '
  const tail = after === '' || /^[\s.,;:!?)\]}"'”’]/u.test(after) ? '' : ' '
  return lead + words + tail
}
