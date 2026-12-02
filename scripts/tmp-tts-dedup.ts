/**
 * Proves the one thing the prefetch change depends on: concurrent requests for the same
 * recording cause ONE synthesis, not one each.
 *
 * Why it matters. Warming a generated test and opening its page happen seconds apart and
 * ask for the same keys in the same order. The stored object cannot stop the second
 * synthesis, because it does not exist until the first one finishes — so without the
 * in-flight map in `core/tts/cache.ts` both callers synthesise, and on a cloud voice both
 * are billed.
 *
 * Method: a text no one has synthesised before (timestamped, so a rerun is a fresh miss),
 * requested four times at once. The event log says which path each call took, and the wall
 * time says whether the work happened once or four times — Piper is CPU-bound, so four
 * syntheses cannot overlap away.
 *
 * Leaves one small WAV in S3 per run.
 *
 * Run: pnpm tsx scripts/tmp-tts-dedup.ts
 */
import { storeFinnishAudio, audioKeyFor } from "../src/core/tts/cache.js"
import type { Voice } from "../src/core/tts/voice.js"

/** The local voice: free, no API key, and CPU-bound enough to make double work obvious. */
const voice: Voice = { provider: "server" }

const CALLS = 4

async function main() {
  const text = `Tämä on kokeilu numero ${Date.now()}.`
  const expected = audioKeyFor(text, voice)

  console.log(`\ntext:     ${text}`)
  console.log(`expected: ${expected}\n`)

  console.log(`--- ${CALLS} concurrent calls (all for the same recording) ---`)
  const concurrentStart = Date.now()
  const keys = await Promise.all(
    Array.from({ length: CALLS }, () => storeFinnishAudio(text, voice)),
  )
  const concurrentMs = Date.now() - concurrentStart

  console.log(`\n--- one more call, after the object exists ---`)
  const afterStart = Date.now()
  const afterKey = await storeFinnishAudio(text, voice)
  const afterMs = Date.now() - afterStart

  const agreed = keys.every((key) => key === expected) && afterKey === expected

  console.log(`\nresults`)
  console.log(`  ${CALLS} concurrent calls took   ${concurrentMs}ms`)
  console.log(`  the later call took         ${afterMs}ms`)
  console.log(`  every call returned the expected key: ${agreed}`)
  console.log(`\nRead the events above: expect one "tts.synthesised" and ${CALLS - 1}`)
  console.log(`× "tts.joined_in_flight", then "tts.cache_hit" for the later call.`)
  console.log(`${CALLS} × "tts.synthesised" would mean the in-flight map is not working.\n`)

  if (!agreed) process.exitCode = 1
}

void main()
