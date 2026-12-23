import type { SoundKind } from '../../shared/settings'
import { api } from './ipc'

let playing: HTMLAudioElement | null = null

/** Plays the sound that is set for `kind`, in place of one that still plays. `volume` is in percent. */
export async function playSound(kind: SoundKind, volume: number): Promise<void> {
  const url = URL.createObjectURL(new Blob([(await api.settings.sound(kind)) as Uint8Array<ArrayBuffer>]))
  playing?.pause()
  const audio = (playing = new Audio(url))
  audio.volume = Math.min(100, Math.max(0, volume)) / 100
  // A pause ends it too: the bytes go in either case.
  for (const end of ['ended', 'pause', 'error']) audio.addEventListener(end, () => URL.revokeObjectURL(url), { once: true })
  await audio.play()
}
