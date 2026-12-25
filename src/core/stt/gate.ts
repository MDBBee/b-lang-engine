/**
 * How many local transcriptions may run at once, anywhere in the engine.
 *
 * `POST /api/transcribe` answers a waiting caller rather than queueing a job, so none of
 * the job lanes bound it. What bounded it instead was a promise chain written into
 * `orukeet.ts`: strictly one decode at a time, chosen in code and invisible to anybody
 * running the engine. This replaces that with a number an admin owns, because the second
 * slot is paid for in memory — and an instance killed for exceeding its memory takes
 * authentication, tests and every running job down with it, the queue being in-process.
 *
 * **Measured 2026-12-25, `scripts/tmp-stt-concurrency.ts`, on a 12-core machine.** Two
 * decodes share one recognizer for the first time here, so both halves of that were
 * checked rather than assumed:
 *
 * - **The transcripts are unaffected.** Two different passages transcribed together came
 *   back identical to the same two transcribed one after the other, at both lengths below.
 * - **The cost is the recording's length, not the slot.** Two near-full-length dictations
 *   (50s and 43s) peaked at **2218 MB against 1452 MB** serially — **+766 MB** for the
 *   second slot — and finished in 9.0s against 14.7s. Two one-sentence dictations cost
 *   **+84 MB**. The arena grows with the audio, so the limit matters most exactly when
 *   people are dictating full answers.
 *
 * A `PQueue` rather than the hand-off chain `tts/gate.ts` uses, because this is a memory
 * lever an admin changes under load: `PQueue` applies a new concurrency to the live queue,
 * so lowering it holds the next decode back as soon as it is saved and raising it starts
 * waiting ones at once. The chain reads its limit only as a caller arrives, so a caller
 * already waiting is admitted under the old number — for a setting whose point is heading
 * off an OOM, too late.
 *
 * A caller that arrives with the gate full **waits** rather than being refused: dictation
 * late is the right answer, and a 429 would send the student back to typing.
 *
 * Cloud transcription is deliberately **not** gated — it spends no memory of ours, and
 * queueing it would add latency for nothing.
 */
import PQueue from "p-queue"

/**
 * Transcriptions at once with nothing configured.
 *
 * 2, matching the inline speech gate, and like the `ocr` and `voice` lanes it has no
 * environment variable: this number is only ever chosen from the queue panel. Note it is
 * a **raise** on what the engine did before — the decode path was strictly serial — so an
 * instance sized against one decode wants this set to 1.
 */
export const STT_SLOTS_DEFAULT = 2

const queue = new PQueue({ concurrency: STT_SLOTS_DEFAULT })

/** Runs `work` once a slot is free. The slot is released however `work` ends. */
export function withSttSlot<T>(work: () => Promise<T>): Promise<T> {
  return queue.add(work)
}

/** Applied at boot and after every save. Null restores {@link STT_SLOTS_DEFAULT}. */
export function setSttSlots(value: number | null): void {
  queue.concurrency = value ?? STT_SLOTS_DEFAULT
}

/** What the gate is doing now. For tests, and worth having when one is wedged. */
export function sttGateState(): { limit: number; active: number; waiting: number } {
  return { limit: queue.concurrency, active: queue.pending, waiting: queue.size }
}
