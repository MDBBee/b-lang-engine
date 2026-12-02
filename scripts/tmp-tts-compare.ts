/**
 * Side-by-side Finnish voice comparison: local Piper vs each verified OpenRouter TTS model.
 *
 * Writes audio to scripts/tmp-tts-compare/ so the Finnish can be judged by ear. The
 * minimal pairs matter more than the dialogue: Finnish vowel length and consonant
 * gemination carry meaning, so a voice that smooths them teaches the wrong word.
 *
 * Models and API keys come from the llm_models table and the process env, so no secret
 * is ever read by hand.
 *
 * Run: pnpm tsx scripts/tmp-tts-compare.ts
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { eq } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { llmModels } from "../src/core/database/schema.js"
import { synthesizeFinnish } from "../src/core/tts/piper.js"

const OUT = resolve(process.cwd(), "scripts/tmp-tts-compare")

/** Pairs where the only difference is length — and the meaning changes entirely. */
const CASES = [
  { name: "01-pair-tuli", text: "tuli. tuuli. tulli.", note: "fire / wind / customs" },
  { name: "02-pair-tapan", text: "Minä tapan. Minä tapaan.", note: "I kill / I meet" },
  { name: "03-pair-kuka", text: "kuka. kukka.", note: "who / flower" },
  { name: "04-pair-mato", text: "mato. matto. maato.", note: "worm / carpet / nonsense" },
  {
    name: "05-dialogue",
    text:
      "Hyvää päivää, minne haluaisitte mennä? " +
      "Haluaisin mennä rautatieasemalle, kiitos. " +
      "Selvä, matka kestää noin viisitoista minuuttia tähän aikaan päivästä.",
    note: "realistic listening question",
  },
  {
    name: "06-legal",
    text:
      "Taksinkuljettajan on noudatettava liikennesääntöjä ja huolehdittava " +
      "matkustajan turvallisuudesta koko matkan ajan.",
    note: "taxi-exam register",
  },
]

type TtsParams = { voices?: string[]; formats?: string[] } | null

/**
 * Raw PCM to a playable WAV.
 *
 * Assumes 24kHz 16-bit mono, the OpenAI Audio API's pcm shape, since OpenRouter mirrors
 * that API. If a provider differs the audio plays at the wrong pitch, which is obvious
 * by ear — so a wrong guess here is visible rather than silent.
 */
function pcmToWav(pcm: Buffer, sampleRate = 24000): Buffer {
  const header = Buffer.alloc(44)
  header.write("RIFF", 0, "ascii")
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write("WAVE", 8, "ascii")
  header.write("fmt ", 12, "ascii")
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36, "ascii")
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

async function request(model: string, apiKey: string, voice: string | undefined, text: string, format: string) {
  const body: Record<string, unknown> = { model, input: text, response_format: format }
  if (voice) body.voice = voice

  const response = await fetch("https://openrouter.ai/api/v1/audio/speech", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    throw new Error(`${response.status} ${(await response.text()).slice(0, 300)}`)
  }
  return Buffer.from(await response.arrayBuffer())
}

/**
 * Asks for mp3, and if the provider rejects it, retries with the format its error names.
 * Format support is per-model, so the real implementation has to do the same.
 */
async function viaOpenRouter(model: string, apiKey: string, voice: string | undefined, text: string) {
  try {
    return { bytes: await request(model, apiKey, voice, text, "mp3"), ext: "mp3" }
  } catch (error) {
    const message = (error as Error).message
    const supported = /Supported:\s*([a-z0-9, ]+)/i.exec(message)?.[1]?.split(/,\s*/)[0]
    if (!supported) throw error

    const bytes = await request(model, apiKey, voice, text, supported)
    return supported === "pcm"
      ? { bytes: pcmToWav(bytes), ext: "wav" }
      : { bytes, ext: supported }
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true })

  const models = await db.select().from(llmModels).where(eq(llmModels.application, "audio-tts"))

  console.log(`\nTTS models in the catalogue: ${models.length}`)
  for (const m of models) {
    const params = m.declaredTtsParams as TtsParams
    console.log(
      `  • ${m.value}  (${m.label})  probedTts=${m.probedTts ?? "—"}  ` +
        `voices=${params?.voices?.length ?? 0}  key=${m.apiKeyEnv}`,
    )
  }
  if (models.length === 0) {
    console.log("  none found — are the two models saved with application 'audio-tts'?")
  }

  console.log(`\nwriting to ${OUT}\n`)

  for (const testCase of CASES) {
    console.log(`${testCase.name}  (${testCase.note})`)

    // Baseline: the local voice we are keeping as the fallback.
    try {
      const started = performance.now()
      const wav = await synthesizeFinnish(testCase.text)
      const took = ((performance.now() - started) / 1000).toFixed(2)
      writeFileSync(resolve(OUT, `${testCase.name}--piper.wav`), wav)
      console.log(`   piper                         ${took}s  ${(wav.length / 1024).toFixed(0)}KB`)
    } catch (error) {
      console.log(`   piper                         FAILED  ${(error as Error).message}`)
    }

    for (const model of models) {
      const apiKey = process.env[model.apiKeyEnv] ?? process.env.OPENROUTER_API_KEY
      if (!apiKey) {
        console.log(`   ${model.value.padEnd(28)}  SKIPPED  ${model.apiKeyEnv} is not set`)
        continue
      }

      const params = model.declaredTtsParams as TtsParams
      const voice = params?.voices?.[0]
      const safe = model.value.replace(/[^a-z0-9]+/gi, "-")

      try {
        const started = performance.now()
        const { bytes, ext } = await viaOpenRouter(model.value, apiKey, voice, testCase.text)
        const took = ((performance.now() - started) / 1000).toFixed(2)
        writeFileSync(resolve(OUT, `${testCase.name}--${safe}.${ext}`), bytes)
        console.log(
          `   ${model.value.padEnd(28)}  ${took}s  ${(bytes.length / 1024).toFixed(0)}KB  .${ext}` +
            `${voice ? `  voice=${voice}` : ""}`,
        )
      } catch (error) {
        console.log(`   ${model.value.padEnd(28)}  FAILED  ${(error as Error).message}`)
      }
    }
    console.log("")
  }

  console.log("Listen to the pair files first. If long vowels and double consonants are")
  console.log("indistinguishable, that model will teach learners the wrong words.\n")
  process.exit(0)
}

await main()
