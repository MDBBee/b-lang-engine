import { env } from "./config.js"

let parserWorkersOverride: number | null = null
let ttsThreadsOverride: number | null = null
let voiceSlotsOverride: number | null = null

export function applyTuning(values: {
  parserWorkers?: number | null
  ttsThreads?: number | null
}): void {
  if (values.parserWorkers != null) parserWorkersOverride = values.parserWorkers
  if (values.ttsThreads != null) ttsThreadsOverride = values.ttsThreads
}

export function parserWorkers(): number {
  return parserWorkersOverride ?? env.LITEPARSE_POOL_SIZE
}

export function ttsThreads(): number {
  return ttsThreadsOverride ?? env.TTS_THREADS
}

export function voiceSlots(): number {
  return voiceSlotsOverride ?? env.TTS_CONCURRENCY
}

export function setVoiceSlots(value: number | null): void {
  voiceSlotsOverride = value
}

export function activeTuning(): {
  parserWorkers: number
  ttsThreads: number
  voiceSlots: number
} {
  return { parserWorkers: parserWorkers(), ttsThreads: ttsThreads(), voiceSlots: voiceSlots() }
}
