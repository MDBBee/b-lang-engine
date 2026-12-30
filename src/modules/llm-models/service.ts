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
import { declareModel, fetchOpenRouterModels } from "../../core/llm/declare.js"
import { verifyModel } from "../../core/llm/verify.js"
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

  forgetModelCatalogue()

  if (unlisted) return { ...inserted!, capableFor: capableTasks(inserted!) }

  const verified = await verifyModel(input.value)
  return { ...verified, capableFor: capableTasks(verified) }
}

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
