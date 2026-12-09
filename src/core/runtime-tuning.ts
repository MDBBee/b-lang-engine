/**
 * Two tuning values that are read once per process, and the overrides an admin saves.
 *
 * The parser pool (`extract/liteparse.ts`) and the Piper voice (`tts/piper.ts`) are each
 * built on first use and then cached for the life of the process, so neither can be
 * changed on a running engine. They are still worth configuring — `parserWorkers` is the
 * memory lever for the whole instance — so the value is stored in the database and read
 * here, which means it takes effect at the next boot.
 *
 * This module exists so that `core/` keeps its own counsel: it holds the resolved numbers
 * and nothing else, and `server.ts` is what reads the admin row and calls `applyTuning`
 * before anything parses or speaks. Without that the stored value would be inert and the
 * settings page would be lying.
 *
 * Unset, both fall through to the environment variable, which is what every deploy ran on
 * before these were configurable.
 */
import { env } from "./config.js"

let parserWorkersOverride: number | null = null
let ttsThreadsOverride: number | null = null

/** Called once at boot with whatever the admin row holds. Nulls change nothing. */
export function applyTuning(values: {
  parserWorkers?: number | null
  ttsThreads?: number | null
}): void {
  if (values.parserWorkers != null) parserWorkersOverride = values.parserWorkers
  if (values.ttsThreads != null) ttsThreadsOverride = values.ttsThreads
}

/** Parser worker processes. The ceiling on simultaneous extraction, and on its memory. */
export function parserWorkers(): number {
  return parserWorkersOverride ?? env.LITEPARSE_POOL_SIZE
}

/** Threads one Piper synthesis may use. */
export function ttsThreads(): number {
  return ttsThreadsOverride ?? env.TTS_THREADS
}

/** What is in force right now, for the settings panel to show beside what is saved. */
export function activeTuning(): { parserWorkers: number; ttsThreads: number } {
  return { parserWorkers: parserWorkers(), ttsThreads: ttsThreads() }
}
