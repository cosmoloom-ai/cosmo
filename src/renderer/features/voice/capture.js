/** Runs where the browser plays sound: hands on what the microphone gives, a twentieth of a second at a time. */
const LENGTH = sampleRate / 20

class Capture extends AudioWorkletProcessor {
  chunk = new Float32Array(LENGTH)
  filled = 0

  process([input]) {
    for (const sample of input[0] ?? []) {
      this.chunk[this.filled++] = sample
      if (this.filled < LENGTH) continue
      this.port.postMessage(this.chunk, [this.chunk.buffer])
      this.chunk = new Float32Array(LENGTH)
      this.filled = 0
    }
    return true
  }
}

registerProcessor('capture', Capture)
