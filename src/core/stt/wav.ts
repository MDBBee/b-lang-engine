/**
 * A WAV's samples, for feeding the local recognizer.
 *
 * The browser records Opus or AAC, which Node cannot decode and sherpa does not read, so
 * the view converts a recording to WAV before it uploads one — see
 * `b-lang-view/lib/audio-dictation.ts`. This is the other half of that: the bytes back to
 * the `Float32Array` `acceptWaveform` wants.
 *
 * **Nothing resamples here.** sherpa builds its own resampler when the rate is not 16 kHz
 * — measured: a 22050 Hz clip logs `Creating a resampler` and transcribes identically to
 * one resampled by hand with `LinearResampler`. That is why the browser is told to send
 * whatever rate it decoded at: asking WebKit for 16 kHz is the one thing it refuses, as
 * Safari enforces a 44100 Hz floor on `OfflineAudioContext`.
 */
export class WavError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = "WavError"
  }
}

/** Only 16-bit PCM, which is the one thing the view's encoder writes. */
const PCM_16_BIT = 1

/**
 * Samples and their rate, by walking the file's chunks.
 *
 * Walked rather than read at fixed offsets because a WAV is a RIFF container: a `LIST`
 * chunk carrying metadata legitimately sits between `fmt ` and `data`, and assuming the
 * canonical 44-byte header reads that metadata as audio.
 */
export function readWav(buffer: Buffer): { samples: Float32Array; sampleRate: number } {
  if (buffer.length < 12 || buffer.toString("ascii", 0, 4) !== "RIFF") {
    throw new WavError("The recording is not a WAV file.", "TRANSCRIBE_BAD_WAV")
  }

  let format = 0
  let channels = 1
  let sampleRate = 0
  let offset = 12

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    const body = offset + 8

    if (id === "fmt ") {
      format = buffer.readUInt16LE(body)
      channels = buffer.readUInt16LE(body + 2)
      sampleRate = buffer.readUInt32LE(body + 4)
    } else if (id === "data") {
      if (format !== PCM_16_BIT) {
        throw new WavError("The recording is not 16-bit PCM.", "TRANSCRIBE_BAD_WAV")
      }
      // Clamped to what is actually present: a recording cut off in transit reports the
      // length it meant to have, and reading past the buffer would throw instead.
      const bytes = Math.min(size, buffer.length - body)
      return { samples: toMono(buffer, body, bytes, channels), sampleRate }
    }

    // Chunks are word-aligned, so an odd length carries one pad byte that is not counted.
    offset = body + size + (size % 2)
  }

  throw new WavError("The recording has no audio in it.", "TRANSCRIBE_NO_AUDIO")
}

/**
 * Interleaved 16-bit frames to mono floats.
 *
 * Averaged rather than taking the left channel: a phone that records one side quietly
 * would otherwise lose half the speaker's level. The view already downmixes, so this is
 * for anything that does not.
 */
function toMono(buffer: Buffer, start: number, bytes: number, channels: number): Float32Array {
  const frames = Math.floor(bytes / 2 / channels)
  const samples = new Float32Array(frames)

  for (let frame = 0; frame < frames; frame += 1) {
    let total = 0
    for (let channel = 0; channel < channels; channel += 1) {
      total += buffer.readInt16LE(start + (frame * channels + channel) * 2)
    }
    samples[frame] = total / channels / 32768
  }

  return samples
}
