import { create } from 'zustand'
import { heardIn, LONGEST_SECONDS } from '../../../shared/voice'
import { toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, type RemoteError } from '../../lib/ipc'
import { currentPage, openOverlay, useNav } from '../../lib/nav'
import { currentPrefs } from '../../lib/prefs'
import { fieldInUse, typeInto } from './fields'
import { record, type Recording, toPcm } from './recorder'

interface Dictation {
  phase: 'idle' | 'starting' | 'listening' | 'writing'
  /** Where the words go. */
  field: HTMLElement | null
}
const IDLE: Dictation = { phase: 'idle', field: null }

/** One dictation at a time, in the whole window. */
export const useDictation = create<Dictation>(() => IDLE)

/** What the meter shows. It changes twenty times a second, so it goes past React. */
type OnSound = (level: number, seconds: number) => void
const meters = new Set<OnSound>()
export function followSound(meter: OnSound): () => void {
  meters.add(meter)
  return () => void meters.delete(meter)
}

let recording: Recording | null = null
/** Counts dictations: an answer that comes after its dictation was cancelled is for nobody. */
let turn = 0
/** The page it was begun on: the same box may be another task's by the time the words are there. */
let place = ''
const here = (): string => JSON.stringify([useNav.getState().root, currentPage()])

/** Begins to listen, or ends it and writes what was said. */
export function toggleDictation(field: HTMLElement | null = null): void {
  const { phase } = useDictation.getState()
  if (phase === 'listening') void finish()
  else if (phase === 'idle') void start(field ?? fieldInUse())
}

/** Held shorter than this, the key was tapped: it listens until the next tap. */
const TAP_MS = 350

/** The key for dictation: held down it listens until it is let go, tapped until it is tapped again. */
export function dictateByKey(): void {
  const byKey = window.event?.type === 'keydown'
  const isNew = useDictation.getState().phase === 'idle'
  toggleDictation()
  if (!byKey || !isNew) return
  const pressed = performance.now()
  const released = (): void => {
    window.removeEventListener('keyup', released, true)
    window.removeEventListener('blur', released)
    if (performance.now() - pressed >= TAP_MS && useDictation.getState().phase === 'listening') void finish()
  }
  // Any key of the chord: macOS says nothing of a letter that is let go while Cmd is down.
  window.addEventListener('keyup', released, true)
  window.addEventListener('blur', released)
}

const setUp = { label: () => t('voice.set_up'), run: (): void => openOverlay('settings', { section: 'voice' }) }
const say = (title: string, action?: { label: () => string; run: () => void }, detail?: string): void =>
  toast({ id: 'voice', title, detail, tone: action || detail ? 'err' : 'info', stay: action ? 12_000 : undefined, actions: action && [{ label: action.label(), run: action.run }] })

async function start(field: HTMLElement | null): Promise<void> {
  if (!field) return say(t('voice.no_field'))
  const mine = ++turn
  place = here()
  useDictation.setState({ phase: 'starting', field })
  window.addEventListener('keydown', onKey, true)
  try {
    const { engine, models } = await api.voice.state()
    if (mine !== turn) return
    const model = models.find(({ id }) => id === currentPrefs().voice.model) ?? models[0]!
    if (!engine || !model.installed) {
      end()
      return say(t(engine ? 'voice.no_model' : 'voice.no_engine'), setUp)
    }
    // The system asks the user the first time.
    if ((await api.voice.microphone()) === 'denied') {
      if (mine === turn) refused()
      return
    }
    if (mine !== turn) return
    const made = await record(currentPrefs().voice.microphone, {
      onSound: (level, seconds) => {
        for (const meter of meters) meter(level, seconds)
        if (seconds >= LONGEST_SECONDS && mine === turn && useDictation.getState().phase === 'listening') void finish()
      },
      onLost: () => void (mine === turn && finish())
    })
    if (mine !== turn) return void made.stop()
    recording = made
    useDictation.setState({ phase: 'listening' })
  } catch (error) {
    if (mine !== turn) return
    end()
    const { name, message } = error as Error
    if (name === 'NotAllowedError') refused()
    else say(t(name === 'NotFoundError' ? 'voice.no_microphone' : 'voice.mic_failed'), undefined, name === 'NotFoundError' ? undefined : message)
  }
}

function refused(): void {
  end()
  say(t('voice.denied'), window.cosmo.platform === 'linux' ? undefined : { label: () => t('voice.open_system_settings'), run: () => void api.voice.openMicrophoneSettings() })
}

const SYSTEM = { darwin: 'mac', win32: 'win' }[window.cosmo.platform as string] ?? 'linux'

/** Ends listening and writes the words into the field. */
async function finish(): Promise<void> {
  const samples = recording?.stop()
  recording = null
  if (!samples) return
  const heard = heardIn(samples)
  if (heard !== 'speech') {
    end()
    return say(t(heard === 'dead' ? `voice.mic_silent_${SYSTEM}` : 'voice.nothing_heard'))
  }
  const mine = turn
  useDictation.setState({ phase: 'writing' })
  try {
    const words = await api.voice.transcribe(toPcm(samples))
    if (mine !== turn) return
    const { field } = useDictation.getState()
    end()
    if (!words) say(t('voice.nothing_heard'))
    else if (here() !== place || !field || !typeInto(field, words)) keepWords(words)
  } catch (error) {
    if (mine !== turn) return
    end()
    const { kind, message } = error as RemoteError
    if (kind === 'no_engine' || kind === 'no_model') say(t(`voice.${kind}`), setUp)
    else if (kind !== 'cancelled') say(t('voice.failed'), undefined, message)
  }
}

/** The user went elsewhere meanwhile: nothing they said is lost, and nothing is written into another box. */
const keepWords = (words: string): void =>
  toast({ id: 'voice', title: t('voice.box_gone'), detail: words, stay: null, actions: [{ label: t('common.copy'), run: () => void navigator.clipboard.writeText(words) }] })

/** Stops at once; nothing is written. */
export function cancelDictation(): void {
  if (useDictation.getState().phase === 'writing') void api.voice.cancel()
  recording?.stop()
  recording = null
  end()
}

function end(): void {
  turn++
  window.removeEventListener('keydown', onKey, true)
  useDictation.setState(IDLE)
}

/** Escape cancels and goes no further: the dialog stays, the agent works on. Enter would send a message that is not written yet, so it ends listening. */
function onKey(event: KeyboardEvent): void {
  const { phase, field } = useDictation.getState()
  const isEnter = event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.target === field
  if (event.key !== 'Escape' && !isEnter) return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (event.key === 'Escape') cancelDictation()
  else if (phase === 'listening') void finish()
}
