import { SAMPLE_RATE } from '../../../shared/voice'
// A file of its own: what may run in the window is only what ships with it, never a `data:` address.
import captureUrl from './capture.js?url&no-inline'

export interface Recording {
  /** Lets go of the microphone; what it gave, mono at `SAMPLE_RATE`. */
  stop: () => Float32Array
}

interface Listener {
  /** How loud the last twentieth of a second was, from 0 to 1, and how long it has been listening. */
  onSound: (level: number, seconds: number) => void
  /** The microphone went away by itself. */
  onLost: () => void
}

/** Listens to the microphone; the system's when the chosen one is not there. */
export async function record(microphone: string, { onSound, onLost }: Listener): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    // Cleaning the echo would turn down what else plays on the computer.
    audio: { deviceId: microphone ? { ideal: microphone } : undefined, channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true }
  })
  // It plays nothing, so it takes no loudspeaker.
  const context = new AudioContext({ sampleRate: SAMPLE_RATE, sinkId: { type: 'none' } } as AudioContextOptions)
  const chunks: Float32Array[] = []
  let length = 0
  const stop = (): Float32Array => {
    for (const track of stream.getTracks()) {
      track.onended = null
      track.stop()
    }
    void context.close()
    const whole = new Float32Array(length)
    let at = 0
    for (const chunk of chunks) {
      whole.set(chunk, at)
      at += chunk.length
    }
    return whole
  }
  try {
    await context.audioWorklet.addModule(captureUrl)
    const capture = new AudioWorkletNode(context, 'capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' })
    capture.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      if (context.state === 'closed') return
      chunks.push(data)
      length += data.length
      onSound(loudness(data), length / SAMPLE_RATE)
    }
    context.createMediaStreamSource(stream).connect(capture).connect(context.destination)
    for (const track of stream.getTracks()) track.onended = onLost
    await context.resume()
  } catch (error) {
    stop()
    throw error
  }
  return { stop }
}

/** As the ear hears it: a quiet voice still moves the meter. */
function loudness(samples: Float32Array): number {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  return Math.min(1, Math.sqrt(peak))
}

/** The samples as the main process takes them: 16 bits each. */
export function toPcm(samples: Float32Array): Uint8Array {
  const pcm = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-1, Math.min(1, samples[i]!)) * 0x7fff
  return new Uint8Array(pcm.buffer)
}
