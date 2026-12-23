/**
 * Admin maintenance of the `llm_models` catalogue.
 *
 * Reads for the rest of the app live in `core/llm/catalogue.ts`. An admin only
 * *names* a model (id, API service, key env var); everything descriptive — label,
 * vendor, context window, pricing, capabilities — is filled by Verify from OpenRouter.
 */
import { eq, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { llmModels } from "../../core/database/schema.js"
import {
  capableTasks,
  forgetModelCatalogue,
  listModels,
  type LlmModel,
  type LlmTask,
} from "../../core/llm/catalogue.js"
import { declareModel, fetchOpenRouterModels, verifyModel } from "../../core/llm/verify.js"
import type { CreateLlmModelInput, UpdateLlmModelInput } from "./validation.js"

export class LlmModelError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400,
  ) {
    super(message)
    this.name = "LlmModelError"
  }
}

export type LlmModelView = LlmModel & { capableFor: LlmTask[] }

/** Each row plus the tasks it is capable of, so the UI can offer only real opt-outs. */
export async function listModelViews(): Promise<LlmModelView[]> {
  return (await listModels()).map((model) => ({ ...model, capableFor: capableTasks(model) }))
}

function assertKeyIsSet(apiKeyEnv: string) {
  if (!process.env[apiKeyEnv]) {
    throw new LlmModelError(
      `${apiKeyEnv} is not set in the engine's environment. Add it to .env and restart first.`,
      "API_KEY_ENV_MISSING",
    )
  }
}

/**
 * Add a model by name, then verify it at once: declare fills the descriptive columns
 * (and rejects an id OpenRouter does not list), and the probes prove its abilities.
 */
export async function createModel(input: CreateLlmModelInput): Promise<LlmModelView> {
  const [existing] = await db
    .select({ value: llmModels.value })
    .from(llmModels)
    .where(eq(llmModels.value, input.value))
    .limit(1)
  if (existing) {
    throw new LlmModelError(`${input.value} is already in the catalogue.`, "DUPLICATE_MODEL", 409)
  }
  assertKeyIsSet(input.apiKeyEnv)

  // Auto-detect the application from OpenRouter's catalogs so a TTS model is not
  // rejected just because the form left the default "Text & Vision" selected.
  const [textModels, ttsModels, sttModels] = await Promise.all([
    fetchOpenRouterModels("text-vision"),
    fetchOpenRouterModels("audio-tts"),
    fetchOpenRouterModels("audio-stt"),
  ])
  const inTts = ttsModels.some((model) => model.id === input.value)
  const inStt = sttModels.some((model) => model.id === input.value)
  const inText = textModels.some((model) => model.id === input.value)
  const application = inTts
    ? "audio-tts"
    : inStt
      ? "audio-stt"
      : inText
        ? "text-vision"
        : (input.application ?? "text-vision")

  /**
   * A transcription model OpenRouter does not list is stored anyway, undeclared.
   *
   * Measured 2026-12-23: `fish-audio/transcribe-2-pro:free` transcribes Finnish correctly
   * but appears in no OpenRouter listing — the transcription endpoint offers
   * `fish-audio/transcribe-1-pro` and `fish-audio/transcribe-1` only. Refusing it would
   * make a working model unaddable, so the row is kept with `declaredAt` left null and the
   * panel marks it unverified. Only this application takes that path: for a chat or speech
   * model an unlisted id is still a typo.
   */
  const unlisted = application === "audio-stt" && !inStt
  const declared = unlisted ? null : await declareModel(input.value, application as any)
  const [{ next }] = await db
    .select({ next: sql<number>`coalesce(max(${llmModels.sortOrder}), 0) + 1` })
    .from(llmModels)

  const [inserted] = await db
    .insert(llmModels)
    .values({
      value: input.value,
      provider: input.provider,
      application,
      apiKeyEnv: input.apiKeyEnv,
      label: declared?.label ?? input.value,
      vendor: declared?.vendor ?? input.provider,
      contextWindow: declared?.contextWindow ?? 0,
      sortOrder: Number(next),
    })
    .returning()

  // Before `verifyModel`, not after it. Verify probes through `apiKeyFor`, which reads
  // the cached rows — and the admin's panel load has just filled that cache without this
  // row in it. Left stale, `apiKeyFor` would miss the new model, fall back to
  // OPENROUTER_API_KEY and store verdicts probed on the wrong key.
  forgetModelCatalogue()

  // Nothing to verify against: `verifyModel` declares first, and declaring is the step
  // that has no answer for this id.
  if (unlisted) return { ...inserted!, capableFor: capableTasks(inserted!) }

  const verified = await verifyModel(input.value)
  return { ...verified, capableFor: capableTasks(verified) }
}

/**
 * Rows are addressed by their uuid `id`, never by `value`: a model id such as
 * `openai/gpt-4o-mini` contains a slash, so it cannot be a path parameter.
 */
export async function updateModel(id: string, input: UpdateLlmModelInput): Promise<LlmModelView> {
  if (input.apiKeyEnv) assertKeyIsSet(input.apiKeyEnv)

  const [updated] = await db
    .update(llmModels)
    .set({ ...input, updatedAt: new Date() })
    .where(eq(llmModels.id, id))
    .returning()

  forgetModelCatalogue()
  if (!updated) throw new LlmModelError("Model not found.", "NOT_FOUND", 404)
  return { ...updated, capableFor: capableTasks(updated) }
}

export async function deleteModel(id: string): Promise<void> {
  const [deleted] = await db
    .delete(llmModels)
    .where(eq(llmModels.id, id))
    .returning({ id: llmModels.id })

  forgetModelCatalogue()
  if (!deleted) throw new LlmModelError("Model not found.", "NOT_FOUND", 404)
}

/** Fetch the dedicated TTS catalog entry (voices, formats, speed range) for one model. */
export async function getTtsDetails(id: string): Promise<unknown> {
  const [row] = await db
    .select({ value: llmModels.value })
    .from(llmModels)
    .where(eq(llmModels.id, id))
    .limit(1)
  if (!row) throw new LlmModelError("Model not found.", "NOT_FOUND", 404)
  const response = await fetch(
    `https://openrouter.ai/api/v1/audio/speech/models/${encodeURIComponent(row.value)}`,
  )
  if (!response.ok)
    throw new LlmModelError(
      "Could not load TTS details from OpenRouter.",
      "TTS_DETAILS_FAILED",
      502,
    )
  return response.json()
}

/** Declare + probe one model's capabilities and persist the verdicts. */
export async function verifyModelById(id: string): Promise<LlmModelView> {
  const [row] = await db
    .select({ value: llmModels.value })
    .from(llmModels)
    .where(eq(llmModels.id, id))
    .limit(1)
  if (!row) throw new LlmModelError("Model not found.", "NOT_FOUND", 404)
  const verified = await verifyModel(row.value)
  return { ...verified, capableFor: capableTasks(verified) }
}
