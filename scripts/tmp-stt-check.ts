/**
 * The local transcription path end to end, without a browser or a running engine.
 *
 * Piper speaks, the result is written as a WAV exactly as the view's encoder would, and
 * `readWav` + `transcribeLocally` read it back — so this exercises the same two modules a
 * real request does. Run it rather than booting a second engine: a boot runs
 * `recoverInterruptedJobs()` and would fail the live engine's jobs.
 *
 *   pnpm tsx scripts/tmp-stt-check.ts
 *
 * Prints the transcript, peak resident memory and the worst event-loop delay seen while
 * decoding. The last of those is the point: `decodeAsync` must keep the API answering, and
 * the synchronous `decode` does not — Piper's own `generateAsync` was measured at 53ms
 * against 6931ms for `generate`, and this path has the same trap.
 */
import { monitorEventLoopDelay } from "node:perf_hooks"
import { createRequire } from "node:module"
import { readFileSync, rmSync } from "node:fs"
import { resolve } from "node:path"
import { tmpdir } from "node:os"
import { readWav } from "../src/core/stt/wav.js"
import { transcribeLocally, MAX_SECONDS, sttInstalled } from "../src/core/stt/orukeet.js"
import { env } from "../src/core/config.js"

const require = createRequire(import.meta.url)
const sherpa = require("sherpa-onnx-node")

/** Peak resident memory so far, in MB. */
const peak = () => Math.round(process.resourceUsage().maxRSS / 1024)

const SENTENCE =
  "Hyvää päivää. Minä opiskelen suomen kieltä ja haluan ajaa taksia Helsingissä. Kiitos paljon."

async function main() {
  if (!sttInstalled()) {
    console.error(`No model in ${env.STT_MODEL_DIR}. Run scripts/fetch-stt-model.sh.`)
    process.exit(1)
  }

  const voice = resolve(process.cwd(), env.TTS_MODEL_DIR)
  const tts = new sherpa.OfflineTts({
    model: {
      vits: {
        model: resolve(voice, "fi_FI-harri-medium.onnx"),
        tokens: resolve(voice, "tokens.txt"),
        dataDir: resolve(voice, "espeak-ng-data"),
      },
      numThreads: 2,
      debug: false,
      provider: "cpu",
    },
  })

  const spoken = tts.generate({ text: SENTENCE, sid: 0, speed: 1.0 })
  const afterPiper = peak()

  // Written and read back as a file so `readWav` parses real bytes, which is the half of
  // this path that only the browser otherwise exercises.
  const file = resolve(tmpdir(), `stt-check-${process.pid}.wav`)

  for (const seconds of [spoken.samples.length / spoken.sampleRate, MAX_SECONDS - 5]) {
    const wanted = Math.round(spoken.sampleRate * seconds)
    const samples = new Float32Array(wanted)
    for (let i = 0; i < wanted; i++) samples[i] = spoken.samples[i % spoken.samples.length]!
    sherpa.writeWave(file, { samples, sampleRate: spoken.sampleRate })

    const wav = readWav(readFileSync(file))
    const loop = monitorEventLoopDelay({ resolution: 10 })
    loop.enable()
    const started = Date.now()
    const text = await transcribeLocally(wav.samples, wav.sampleRate)
    const tookMs = Date.now() - started
    loop.disable()

    console.log(
      JSON.stringify(
        {
          audioSeconds: +(wav.samples.length / wav.sampleRate).toFixed(1),
          sampleRate: wav.sampleRate,
          decodeSeconds: +(tookMs / 1000).toFixed(1),
          worstLoopDelayMs: Math.round(loop.max / 1e6),
          peakMemoryMb: peak(),
          peakAfterPiperAloneMb: afterPiper,
          text,
        },
        null,
        1,
      ),
    )
  }

  rmSync(file, { force: true })
}

await main()
