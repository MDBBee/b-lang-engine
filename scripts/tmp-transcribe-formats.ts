/**
 * Proves the transcriber accepts what browsers actually record, not only WAV.
 *
 * iOS WebKit records m4a and Chromium/Firefox record webm, so the WAV round trip in
 * `tmp-transcribe-check.ts` leaves the two real cases untested. Piper speaks the
 * sentence, ffmpeg re-encodes it into both, and each goes through `transcribeAudio`
 * exactly as the route sends it.
 *
 *   FFMPEG=<path to ffmpeg> pnpm tsx scripts/tmp-transcribe-formats.ts
 *
 * ffmpeg is not a dependency of this app and is only needed to stand in for a browser.
 */
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { synthesizeFinnish } from "../src/core/tts/piper.js"
import { transcribeAudio } from "../src/modules/transcribe/service.js"

const SENTENCE = "Hyvää päivää. Minä asun Helsingissä ja opiskelen suomea."

const CASES = [
  { format: "m4a", args: ["-c:a", "aac"], who: "iPhone Safari/Chrome/Firefox" },
  { format: "webm", args: ["-c:a", "libopus"], who: "Chrome and Firefox on desktop/Android" },
]

async function main() {
  const ffmpeg = process.env.FFMPEG
  if (!ffmpeg) throw new Error("Set FFMPEG to an ffmpeg binary.")

  const dir = mkdtempSync(join(tmpdir(), "stt-"))
  const wav = join(dir, "speech.wav")
  writeFileSync(wav, await synthesizeFinnish(SENTENCE))
  console.log(`spoke: ${SENTENCE}\n`)

  for (const { format, args, who } of CASES) {
    const out = join(dir, `speech.${format}`)
    execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-i", wav, ...args, out])
    const bytes = readFileSync(out)
    const { text } = await transcribeAudio(bytes, format, "fi")
    console.log(`${format} (${who}) — ${bytes.length} bytes`)
    console.log(`  heard: ${text || "(nothing)"}\n`)
  }
}

await main()
