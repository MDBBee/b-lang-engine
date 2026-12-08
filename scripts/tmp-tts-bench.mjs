/**
 * Measures two things the docstrings disagree about:
 *   1. How long Finnish synthesis actually takes.
 *   2. Whether generateAsync blocks the event loop (and whether generate does).
 *
 * Method: a 20ms heartbeat runs throughout. If the loop is blocked, the largest
 * gap between heartbeats will be roughly the synthesis duration. If the work is
 * genuinely offloaded, the gap stays near 20ms.
 *
 * Run: node scripts/tmp-tts-bench.mjs
 */
import { createRequire } from "node:module"
import { resolve } from "node:path"

const require = createRequire(import.meta.url)
const sherpa = require("sherpa-onnx-node")

const dir = resolve(process.cwd(), "models/vits-piper-fi_FI-harri-medium-int8")

const SHORT = "Taksinkuljettajan on noudatettava liikennesääntöjä."
const DIALOGUE = [
  "Hyvää päivää, minne haluaisitte mennä?",
  "Haluaisin mennä rautatieasemalle, kiitos.",
  "Selvä, matka kestää noin viisitoista minuuttia tähän aikaan päivästä.",
  "Kuinka paljon se maksaa suunnilleen?",
  "Noin kaksikymmentä euroa, riippuen liikenteestä.",
].join(" ")

/** Tracks the worst delay the event loop suffered while `fn` ran. */
async function watchLoop(label, fn) {
  let last = performance.now()
  let worstGap = 0
  const beat = setInterval(() => {
    const now = performance.now()
    worstGap = Math.max(worstGap, now - last)
    last = now
  }, 20)

  const started = performance.now()
  let samples = 0
  let elapsed = 0
  try {
    samples = await fn()
    elapsed = performance.now() - started
  } finally {
    // Let the loop turn once before stopping the heartbeat. Without this, a stall
    // caused by a synchronous call is never recorded: clearInterval runs in the
    // same tick, cancelling the pending callback that would have measured it.
    await new Promise((r) => setTimeout(r, 40))
    clearInterval(beat)
  }

  const seconds = (samples / 22050).toFixed(1)
  console.log(
    `${label.padEnd(34)} took ${(elapsed / 1000).toFixed(2)}s  ` +
      `audio ${seconds}s  worst loop stall ${worstGap.toFixed(0)}ms`,
  )
}

const tts = await sherpa.OfflineTts.createAsync({
  model: {
    vits: {
      model: resolve(dir, "fi_FI-harri-medium.onnx"),
      tokens: resolve(dir, "tokens.txt"),
      dataDir: resolve(dir, "espeak-ng-data"),
    },
    numThreads: 2,
    debug: false,
    provider: "cpu",
  },
  maxNumSentences: 1,
})

console.log(`\nmodel loaded — sampleRate ${tts.sampleRate}, speakers ${tts.numSpeakers}`)
console.log(`cpus: ${(await import("node:os")).cpus().length}\n`)

await watchLoop("generateAsync  one sentence", async () => {
  const a = await tts.generateAsync({ text: SHORT, sid: 0, speed: 1.0 })
  return a.samples.length
})

await watchLoop("generateAsync  short dialogue", async () => {
  const a = await tts.generateAsync({ text: DIALOGUE, sid: 0, speed: 1.0 })
  return a.samples.length
})

await watchLoop("generate (SYNC)  short dialogue", async () => {
  const a = tts.generate({ text: DIALOGUE, sid: 0, speed: 1.0 })
  return a.samples.length
})

console.log(
  "\nIf the sync row stalls the loop and the async rows do not, generateAsync offloads.\n",
)
process.exit(0)
