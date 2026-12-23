#!/usr/bin/env python3
"""Makes Cosmo's two notice sounds from scratch (no recordings, no samples).

    python3 crates/cosmo-app/assets/sounds/make-sounds.py

Writes `done.wav` and `request.wav` next to this script: 16-bit PCM, mono,
44.1 kHz. Each sound is a few struck notes; a note is a sum of sine partials,
each with its own amplitude and decay, shaped by a short linear attack and an
exponential release. The output is deterministic, so running the script again
gives byte-identical files. Only the standard library is used.

- done: a soft, rising major third (E5 then G#5), the second note longer,
  like a small glass being tapped twice. It says "finished", without urgency.
- request: three quick bell strikes (A5, E6, A5) with slightly inharmonic
  upper partials, brighter and more insistent: someone needs the user.
"""

import math
import pathlib
import struct
import wave

RATE = 44_100
PEAK = 0.70  # of full scale, about -3 dBFS


def note_hz(name: str) -> float:
    """`A4` = 440 Hz equal temperament; `C#5`, `G#5`... (sharps only)."""
    steps = {"C": -9, "C#": -8, "D": -7, "D#": -6, "E": -5, "F": -4, "F#": -3,
             "G": -2, "G#": -1, "A": 0, "A#": 1, "B": 2}
    pitch, octave = name[:-1], int(name[-1])
    return 440.0 * 2 ** ((steps[pitch] + 12 * (octave - 4)) / 12)


def strike(buf, start_s, freq, partials, length_s, attack_s=0.004, gain=1.0):
    """Adds one struck note to `buf` (a list of floats).

    `partials`: (frequency ratio, amplitude, decay time constant in s).
    """
    first = int(start_s * RATE)
    count = int(length_s * RATE)
    attack = max(1, int(attack_s * RATE))
    fade = int(0.02 * RATE)  # the last 20 ms go to silence, no click
    for i in range(count):
        t = i / RATE
        s = 0.0
        for ratio, amp, tau in partials:
            s += amp * math.exp(-t / tau) * math.sin(2 * math.pi * freq * ratio * t)
        env = min(1.0, i / attack)
        if i > count - fade:
            env *= (count - i) / fade
        j = first + i
        if j < len(buf):
            buf[j] += gain * env * s


def render(length_s, notes):
    buf = [0.0] * int(length_s * RATE)
    for note in notes:
        strike(buf, **note)
    top = max(abs(x) for x in buf) or 1.0
    return [x * PEAK / top for x in buf]


def write(path: pathlib.Path, samples):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b"".join(struct.pack("<h", round(x * 32767)) for x in samples))


# Glass: a strong fundamental, a weak octave, a faint twelfth; quick highs.
GLASS = [(1.0, 1.0, 0.32), (2.0, 0.28, 0.12), (3.0, 0.08, 0.06)]
# Bell: inharmonic upper partials (the 2.76 and 5.40 of a free bar), short.
BELL = [(1.0, 1.0, 0.22), (2.76, 0.35, 0.08), (5.40, 0.12, 0.04)]


def done():
    return render(0.95, [
        dict(start_s=0.00, freq=note_hz("E5"), partials=GLASS, length_s=0.40, gain=0.8),
        dict(start_s=0.13, freq=note_hz("G#5"), partials=GLASS, length_s=0.80, gain=1.0),
    ])


def request():
    return render(0.85, [
        dict(start_s=0.00, freq=note_hz("A5"), partials=BELL, length_s=0.30, gain=0.9),
        dict(start_s=0.11, freq=note_hz("E6"), partials=BELL, length_s=0.30, gain=0.8),
        dict(start_s=0.22, freq=note_hz("A5"), partials=BELL, length_s=0.62, gain=1.0),
    ])


def main():
    here = pathlib.Path(__file__).resolve().parent
    write(here / "done.wav", done())
    write(here / "request.wav", request())


if __name__ == "__main__":
    main()
