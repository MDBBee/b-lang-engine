import { describe, expect, it } from "vitest"
import { readWav, WavError } from "./wav.js"

/** A canonical 16-bit PCM WAV, with optional extra chunks before `data`. */
function wav(
  frames: number[][],
  sampleRate = 16000,
  extraChunk?: { id: string; bytes: number },
): Buffer {
  const channels = frames[0]?.length ?? 1
  const dataBytes = frames.length * channels * 2
  const extraBytes = extraChunk ? 8 + extraChunk.bytes + (extraChunk.bytes % 2) : 0
  const buffer = Buffer.alloc(12 + 24 + extraBytes + 8 + dataBytes)

  buffer.write("RIFF", 0, "ascii")
  buffer.writeUInt32LE(buffer.length - 8, 4)
  buffer.write("WAVE", 8, "ascii")

  buffer.write("fmt ", 12, "ascii")
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20) // PCM
  buffer.writeUInt16LE(channels, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * channels * 2, 28)
  buffer.writeUInt16LE(channels * 2, 32)
  buffer.writeUInt16LE(16, 34)

  let offset = 36
  if (extraChunk) {
    buffer.write(extraChunk.id, offset, "ascii")
    buffer.writeUInt32LE(extraChunk.bytes, offset + 4)
    offset += 8 + extraChunk.bytes + (extraChunk.bytes % 2)
  }

  buffer.write("data", offset, "ascii")
  buffer.writeUInt32LE(dataBytes, offset + 4)
  let at = offset + 8
  for (const frame of frames) {
    for (const sample of frame) {
      buffer.writeInt16LE(sample, at)
      at += 2
    }
  }
  return buffer
}

describe("readWav", () => {
  it("reads samples and the rate the file declares", () => {
    const { samples, sampleRate } = readWav(wav([[0], [16384], [-16384]], 44100))
    expect(sampleRate).toBe(44100)
    expect(Array.from(samples)).toEqual([0, 0.5, -0.5])
  })

  it("does not resample, because sherpa does that itself", () => {
    expect(readWav(wav([[0]], 48000)).sampleRate).toBe(48000)
  })

  it("averages channels rather than taking the first", () => {
    // A phone recording one side quietly keeps its level this way.
    const { samples } = readWav(
      wav([
        [32766, 0],
        [0, 0],
      ]),
    )
    // Averaged this is 0.5; taking the first channel alone would give 1.0.
    expect(samples[0]).toBeCloseTo(0.5, 3)
  })

  it("walks past a chunk between fmt and data", () => {
    // A LIST chunk of metadata legitimately sits there, and reading at a fixed 44-byte
    // offset would transcribe it as audio.
    const { samples } = readWav(wav([[16384]], 16000, { id: "LIST", bytes: 10 }))
    expect(Array.from(samples)).toEqual([0.5])
  })

  it("reads only the bytes present when a recording was cut off in transit", () => {
    const full = wav([[16384], [16384], [16384]])
    const { samples } = readWav(full.subarray(0, full.length - 2))
    expect(samples).toHaveLength(2)
  })

  it("refuses something that is not a WAV", () => {
    expect(() => readWav(Buffer.from("webm bytes, not a riff container"))).toThrow(WavError)
  })

  it("refuses a WAV with no audio in it", () => {
    const headerOnly = wav([[0]]).subarray(0, 36)
    expect(() => readWav(headerOnly)).toThrow(/no audio/)
  })

  it("refuses a format that is not 16-bit PCM", () => {
    const float = wav([[0]])
    float.writeUInt16LE(3, 20) // IEEE float
    expect(() => readWav(float)).toThrow(/16-bit PCM/)
  })
})
