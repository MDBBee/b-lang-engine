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

export async function queueSettingsView() {
  const saved = await getQueueSettings()
  return {
    saved,
    lanes: laneSnapshots(),
    active: activeTuning(),
    environment: {
      jobGenerateConcurrency: LANE_DEFAULTS.generate,
      jobOcrConcurrency: LANE_DEFAULTS.ocr,
      jobVoiceConcurrency: LANE_DEFAULTS.voice,
      parserWorkers: env.LITEPARSE_POOL_SIZE,
      ttsThreads: env.TTS_THREADS,
      voiceSlots: env.TTS_CONCURRENCY,
      sttSlots: STT_SLOTS_DEFAULT,
    },
    restartRequired: ["parserWorkers", "ttsThreads"] as const,
  }
}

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
      ttsProvider: LOCAL_TTS_PROVIDER,
      ...patch,
    })
  }
  forgetSettingsRows()

  await applyLaneLimits()
  return queueSettingsView()
}

export async function applyLaneLimits(): Promise<void> {
  const saved = await getQueueSettings()

  for (const lane of Object.keys(LANE_FIELD) as LaneName[]) {
    setLaneConcurrency(lane, saved[LANE_FIELD[lane]] ?? LANE_DEFAULTS[lane])
  }

  setVoiceSlots(saved.voiceSlots)
  setSttSlots(saved.sttSlots)
}

export async function applyStartupTuning(): Promise<void> {
  const saved = await getQueueSettings()
  applyTuning({ parserWorkers: saved.parserWorkers, ttsThreads: saved.ttsThreads })
}
