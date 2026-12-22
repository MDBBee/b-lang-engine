/**
 * How many Piper syntheses may run at once, anywhere in the engine.
 *
 * `/api/tts` and `/api/tts/chat` synthesise **inline**, inside the request, rather than
 * through the job queue — a caller is waiting for the audio, so there is no job id to
 * hand back. That left them with no ceiling of their own: twenty people pressing play
 * together started twenty syntheses, each claiming `TTS_THREADS` CPU threads, on an
 * instance that has one or two cores. Nothing fails, which is what makes it easy to
 * miss; the work simply shares the CPU and every clip takes many times longer, until
 * requests start timing out at the proxy.
 *
 * The gate sits on `synthesizeFinnish`, so it is **not** only those two routes: every
 * Piper call funnels through `tts/cache.ts`, background `tts-synthesize` jobs included.
 * That is deliberate — the processor is one machine, and a limit that only counted half
 * the work would not bound it. The `voice` lane still caps how many *jobs* run; this
 * caps how many syntheses do, so the lane's effective limit is whichever is lower.
 *
 * A caller that arrives with the gate full waits for a slot rather than being refused —
 * audio late is the right answer, and a 429 would be worse than the contention it
 * replaced.
 *
 * Cloud speech (`tts/openrouter.ts`) is deliberately **not** gated: it spends no CPU of
 * ours, and queueing it would add latency for nothing.
 */
import { voiceSlots } from "../runtime-tuning.js"

let active = 0

/** Callers waiting for a slot, released in the order they arrived. */
const waiting: (() => void)[] = []

/**
 * Runs `work` once a slot is free, releasing it however `work` ends.
 *
 * A finishing caller **hands its slot to the next in line** rather than freeing it and
 * waking somebody to claim it. Freeing first leaves a gap: resolving a waiter only
 * schedules it, so a request arriving in between sees the count already lowered, takes
 * the slot, and the woken waiter takes it as well — two syntheses past the limit, which
 * is the one thing this file exists to prevent. The count only falls when nobody is
 * waiting.
 *
 * The release is in a `finally` because a failed synthesis still holds a slot: without
 * it one `TTS_VOICE_MISSING` would retire a slot for the life of the process, and enough
 * of them would stop the engine speaking at all.
 */
export async function withVoiceSlot<T>(work: () => Promise<T>): Promise<T> {
  if (active >= voiceSlots()) {
    // Resolved by whoever hands the slot over, which is why nothing is incremented here.
    await new Promise<void>((resolve) => waiting.push(resolve))
  } else {
    active += 1
  }

  try {
    return await work()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else active -= 1
  }
}

/** What the gate is doing now. For tests, and worth having when one is wedged. */
export function voiceGateState(): { active: number; waiting: number } {
  return { active, waiting: waiting.length }
}
