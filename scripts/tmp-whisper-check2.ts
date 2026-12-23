/** Round two: long-clip coverage, per-request language, and whether RSS plateaus. */
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { synthesizeFinnish } from "../src/core/tts/piper.js"

const require = createRequire(import.meta.url)
const DIR = resolve(process.cwd(), "models/sherpa-onnx-whisper-small")
const encoder = resolve(DIR, "small-encoder.int8.onnx")
const decoder = resolve(DIR, "small-decoder.int8.onnx")
const tokens = resolve(DIR, "small-tokens.txt")

const rss = () => `${(process.memoryUsage().rss / 1024 / 1024).toFixed(0)} MB`

function readWav(buffer: Buffer) {
  const sampleRate = buffer.readUInt32LE(24)
  let offset = 12
  while (offset < buffer.length - 8) {
    const id = buffer.toString("ascii", offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    if (id === "data") {
      const count = Math.floor(size / 2)
      const samples = new Float32Array(count)
      for (let i = 0; i < count; i += 1) samples[i] = buffer.readInt16LE(offset + 8 + i * 2) / 32768
      return { samples, sampleRate }
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error("no data chunk")
}

/** Six distinct sentences, so a dropped one is visible rather than hidden by repetition. */
const SENTENCES = [
  "Hyvää huomenta, nimeni on Anna ja olen kotoisin Tampereelta.",
  "Haluaisin varata pöydän kahdelle hengelle kello seitsemän.",
  "Juna Turkuun lähtee laiturilta kolme kymmenen minuutin kuluttua.",
  "Tämä kirja maksaa kaksikymmentäviisi euroa ja viisikymmentä senttiä.",
  "Voitteko puhua hieman hitaammin, koska en ymmärrä kaikkea.",
  "Ensi viikolla minun täytyy käydä lääkärissä keskiviikkoaamuna.",
]

async function main() {
  const config = {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      whisper: { encoder, decoder, language: "fi", task: "transcribe" },
      tokens,
      numThreads: 2,
      provider: "cpu",
      debug: false,
    },
  }

  const sherpa = require("sherpa-onnx-node")
  const recognizer = await sherpa.OfflineRecognizer.createAsync(config)
  console.log(`loaded, rss ${rss()}`)

  const decodeOf = async (audio: { samples: Float32Array; sampleRate: number }) => {
    const stream = recognizer.createStream()
    stream.acceptWaveform(audio)
    return (await recognizer.decodeAsync(stream)).text as string
  }

  // [1] Six distinct sentences in one clip, inside the 30s window.
  const longWav = await synthesizeFinnish(SENTENCES.join(" "))
  const long = readWav(longWav)
  console.log(`\n[1] ${(long.samples.length / long.sampleRate).toFixed(1)}s of six sentences`)
  const longText = await decodeOf(long)
  console.log(`    -> ${longText}`)
  for (const [index, sentence] of SENTENCES.entries()) {
    const probe = sentence.split(" ")[2]!.replace(/[.,]/g, "").slice(0, 6)
    console.log(
      `    ${index + 1}. "${probe}" present: ${longText.toLowerCase().includes(probe.toLowerCase())}`,
    )
  }

  // [2] Language per request, via setConfig rather than the stream option.
  const english = readWav(readFileSync(resolve(DIR, "test_wavs/0.wav")))
  const short = readWav(await synthesizeFinnish(SENTENCES[0]))

  console.log(`\n[2] language switching with setConfig`)
  console.log(`    english clip, recognizer still on fi -> ${await decodeOf(english)}`)

  let start = Date.now()
  recognizer.setConfig({
    ...config,
    modelConfig: {
      ...config.modelConfig,
      whisper: { encoder, decoder, language: "en", task: "transcribe" },
    },
  })
  console.log(`    setConfig(en) took ${Date.now() - start}ms, rss ${rss()}`)
  console.log(`    english clip on en -> ${await decodeOf(english)}`)

  start = Date.now()
  recognizer.setConfig(config)
  console.log(`    setConfig(fi) took ${Date.now() - start}ms, rss ${rss()}`)
  console.log(`    finnish clip back on fi -> ${await decodeOf(short)}`)

  // [3] Plateau or leak.
  console.log(`\n[3] same 5s clip, eight times`)
  for (let i = 1; i <= 8; i += 1) {
    const began = Date.now()
    await decodeOf(short)
    console.log(`    ${i}: ${Date.now() - began}ms, rss ${rss()}`)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
