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

const PCM_16_BIT = 1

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
      const bytes = Math.min(size, buffer.length - body)
      return { samples: toMono(buffer, body, bytes, channels), sampleRate }
    }

    offset = body + size + (size % 2)
  }

  throw new WavError("The recording has no audio in it.", "TRANSCRIBE_NO_AUDIO")
}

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
