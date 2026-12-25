/**
 * The admin's queue settings: how much work runs at once, and the two values that need a
 * restart to take effect.
 *
 * Kept on the admin tier row of `app_settings` for the same reason as the retention
 * window beside it — `app_settings` is keyed by tier, and this is app-wide rather than
 * anybody's personal setting. A null field means "use the environment variable", so an
 * untouched database behaves exactly as it did before these existed.
 *
 * **Two kinds of setting live here and the difference is the whole reason for the shape
 * of this file.** The three lane concurrencies are applied to the live queue, so they take
 * effect as they are saved. `parserWorkers` and `ttsThreads` configure objects that are
 * built once per process and cached, so they are read at the next boot — which is why
 * `GET` reports both what is *saved* and what is *in force*, rather than one number that
 * would be wrong for half of them.
 */
import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { appSettings } from "../../core/database/schema.js"
import { forgetSettingsRows } from "../../core/settings-cache.js"
import { env } from "../../core/config.js"
import { LOCAL_TTS_PROVIDER } from "../../core/llm/models.js"
import {
  LANE_DEFAULTS,
  laneSnapshots,
  setLaneConcurrency,
  type LaneName,
} from "../../core/jobs/queue.js"
import { activeTuning, applyTuning, setVoiceSlots } from "../../core/runtime-tuning.js"
import { setSttSlots, STT_SLOTS_DEFAULT } from "../../core/stt/gate.js"
import { ADMIN_TIER_ID } from "../settings/service.js"

/** The stored shape. Every field nullable: null is "use the environment variable". */
export type QueueSettings = {
  jobGenerateConcurrency: number | null
  jobOcrConcurrency: number | null
  jobVoiceConcurrency: number | null
  parserWorkers: number | null
  ttsThreads: number | null
  voiceSlots: number | null
  sttSlots: number | null
}

const EMPTY: QueueSettings = {
  jobGenerateConcurrency: null,
  jobOcrConcurrency: null,
  jobVoiceConcurrency: null,
  parserWorkers: null,
  ttsThreads: null,
  voiceSlots: null,
  sttSlots: null,
}

/** Which stored field drives which lane. */
const LANE_FIELD: Record<LaneName, keyof QueueSettings> = {
  generate: "jobGenerateConcurrency",
  ocr: "jobOcrConcurrency",
  voice: "jobVoiceConcurrency",
}

export async function getQueueSettings(): Promise<QueueSettings> {
  const [row] = await db
    .select({
      jobGenerateConcurrency: appSettings.jobGenerateConcurrency,
      jobOcrConcurrency: appSettings.jobOcrConcurrency,
      jobVoiceConcurrency: appSettings.jobVoiceConcurrency,
      parserWorkers: appSettings.parserWorkers,
      ttsThreads: appSettings.ttsThreads,
      voiceSlots: appSettings.voiceSlots,
      sttSlots: appSettings.sttSlots,
    })
    .from(appSettings)
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .limit(1)

  return row ?? EMPTY
}

/**
 * What the panel reads: the saved values, what is actually in force, and the environment
 * defaults each blank field falls back to.
 *
 * `lanes` carries the live concurrency alongside how many jobs are running and waiting, so
 * one request answers both "what is this set to" and "is it holding anything up" — the
 * second question being the one an admin actually has when they open this.
 */
export async function queueSettingsView() {
  const saved = await getQueueSettings()
  return {
    saved,
    lanes: laneSnapshots(),
    active: activeTuning(),
    /** What a blank field means, so the UI can show it as the placeholder. */
    environment: {
      jobGenerateConcurrency: LANE_DEFAULTS.generate,
      // `generate` comes from JOB_CONCURRENCY; these two have no environment variable and
      // were written into `queue.ts`, which is exactly why they were invisible until now.
      jobOcrConcurrency: LANE_DEFAULTS.ocr,
      jobVoiceConcurrency: LANE_DEFAULTS.voice,
      parserWorkers: env.LITEPARSE_POOL_SIZE,
      ttsThreads: env.TTS_THREADS,
      voiceSlots: env.TTS_CONCURRENCY,
      // No environment variable, like the two lanes above: this one is only ever chosen
      // here, and the gate holds the default.
      sttSlots: STT_SLOTS_DEFAULT,
    },
    /** Named here rather than inferred in the browser, so one place decides. */
    restartRequired: ["parserWorkers", "ttsThreads"] as const,
  }
}

/**
 * Saves a partial change and applies whatever can be applied now.
 *
 * Partial on purpose: the panel saves one field at a time, and a payload that carried
 * every field would let a stale form overwrite a value somebody else had just changed.
 */
export async function saveQueueSettings(patch: Partial<QueueSettings>) {
  const updated = await db
    .update(appSettings)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .returning({ id: appSettings.id })

  if (updated.length === 0) {
    await db.insert(appSettings).values({
      userId: ADMIN_TIER_ID,
      defaultModel: "",
      // Stated rather than left to the column default, which is `openrouter` while a
      // missing row reads as the local provider — see `retention.ts` for the bug this
      // avoids: saving an unrelated setting on a fresh database silently moving the admin
      // tier onto a billed cloud voice.
      ttsProvider: LOCAL_TTS_PROVIDER,
      ...patch,
    })
  }
  forgetSettingsRows()

  // Lane limits only. `applyStartupTuning` is deliberately **not** called here: the
  // parser pool and the Piper voice are already built, so updating the override would
  // change what `active` reports without changing what the engine is doing — and the
  // panel's restart notice compares those two. Applying it here made the notice
  // unreachable and the setting silently inert until the next boot.
  await applyLaneLimits()
  return queueSettingsView()
}

/**
 * Pushes the stored lane limits into the live queue. Boot, and after every save.
 *
 * A blank field restores the environment default rather than leaving the last applied
 * number in place: clearing the box has to be undoable in the same session, or an admin
 * who typed 1 by mistake would have to restart the engine to undo it.
 */
export async function applyLaneLimits(): Promise<void> {
  const saved = await getQueueSettings()

  for (const lane of Object.keys(LANE_FIELD) as LaneName[]) {
    setLaneConcurrency(lane, saved[LANE_FIELD[lane]] ?? LANE_DEFAULTS[lane])
  }

  // The inline speech gate belongs here and not in `applyStartupTuning`: it reads the
  // number on every synthesis, so a save takes effect at once and owes no restart.
  setVoiceSlots(saved.voiceSlots)
  // The transcription gate for the same reason: a `PQueue`, read live, so a lowered
  // limit holds back the next decode rather than waiting for a restart.
  setSttSlots(saved.sttSlots)
}

/**
 * Reads the two restart-only values into the tuning holder. **Boot only.**
 *
 * It has to run before anything parses or speaks, because both objects are built on first
 * use and then cached. Calling it again later would be worse than useless: `activeTuning`
 * is what the settings panel compares a saved value against to decide whether a restart
 * is still owed, so moving it mid-process would report the new number as already in force
 * while the cached parser carried on with the old one.
 */
export async function applyStartupTuning(): Promise<void> {
  const saved = await getQueueSettings()
  applyTuning({ parserWorkers: saved.parserWorkers, ttsThreads: saved.ttsThreads })
}
