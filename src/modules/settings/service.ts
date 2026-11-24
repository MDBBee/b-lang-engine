import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { appSettings } from "../../core/database/schema.js"
import { getModelList, isModelEnabledFor } from "../../core/llm/catalogue.js"
import type { LlmTask } from "../../core/llm/models.js"
import type { UpdateSettingsInput } from "./validation.js"

export class SettingsError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400
  ) {
    super(message)
    this.name = "SettingsError"
  }
}

/**
 * The two activity kinds a user picks a default model for, and the catalogue task that
 * decides which models are eligible:
 *
 * - chat ("chatbot"): the tutor panel and its tool loop.
 * - generation ("taxi-exam"): test questions and taxi-exam questions. That task's
 *   requirement — structured JSON output, past the measured baseline — is the strictest
 *   of the generating tasks, so a model chosen here works for every generation path.
 */
export const CHAT_TASK: LlmTask = "chatbot"
export const GENERATE_TASK: LlmTask = "taxi-exam"

/**
 * The catalogue's first model able to do the task, or "" when it holds none.
 *
 * Deliberately a query and not a constant: a model id written into the code outlives
 * the `llm_models` row it names, so deleting that model as an admin would leave every
 * user without an explicit choice pointed at a model the app cannot call. The table is
 * the only source of truth for which models exist.
 */
async function catalogueDefault(task: LlmTask): Promise<string> {
  const [first] = await getModelList(task)
  return first ?? ""
}

/**
 * Whether a saved pair can still be used. Ollama names are the user's own and never in
 * the catalogue, so they pass through. A cloud model an admin has since deleted or
 * disabled falls back instead of being sent to the provider.
 */
async function usable(provider: string, model: string, task: LlmTask): Promise<boolean> {
  if (!model) return false
  return provider === "ollama" || (await isModelEnabledFor(model, task))
}

export async function getUserSettings(userId: string) {
  const [settings] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.userId, userId))
    .limit(1)

  if (!settings) {
    return {
      userId,
      defaultProvider: "openrouter",
      defaultModel: await catalogueDefault(CHAT_TASK),
      generateProvider: "openrouter",
      generateModel: await catalogueDefault(GENERATE_TASK),
    }
  }

  // A row saved before the generation pair existed has generateModel null, which falls
  // back exactly as a missing row does.
  const savedGenerateModel = settings.generateModel ?? ""

  return {
    ...settings,
    defaultModel: (await usable(settings.defaultProvider, settings.defaultModel, CHAT_TASK))
      ? settings.defaultModel
      : await catalogueDefault(CHAT_TASK),
    generateModel: (await usable(settings.generateProvider, savedGenerateModel, GENERATE_TASK))
      ? savedGenerateModel
      : await catalogueDefault(GENERATE_TASK),
  }
}

/**
 * The model chain for a generating activity, with the user's chosen generate model first.
 *
 * This is how "generation uses one model, chat uses another" holds across the whole app
 * rather than at a handful of call sites. Every generating path asks for its chain here
 * instead of taking `getModelList(task)` directly, so changing the setting changes all
 * of them at once.
 *
 * The chosen model only leads when it is *also* eligible for that task. Eligibility is
 * per task — a streaming tutorial and a json_schema taxi-exam question need different
 * things — and putting an ineligible model first would just burn one failed call before
 * falling through. Keeping the rest of the chain behind it preserves the existing
 * fallback behaviour on rate limits and outages.
 */
export async function generationModels(userId: string, task: LlmTask): Promise<string[]> {
  const chain = await getModelList(task)
  const { generateModel } = await getUserSettings(userId)
  if (!generateModel || !chain.includes(generateModel)) return chain
  return [generateModel, ...chain.filter((model) => model !== generateModel)]
}

export async function updateUserSettings(userId: string, input: UpdateSettingsInput) {
  // Ollama model names are the user's own, so only the cloud catalogue is checked.
  if (input.defaultProvider === "openrouter" && !(await isModelEnabledFor(input.defaultModel, CHAT_TASK))) {
    throw new SettingsError("Choose a supported chat model", "UNSUPPORTED_MODEL")
  }
  if (
    input.generateProvider === "openrouter"
    && input.generateModel
    && !(await isModelEnabledFor(input.generateModel, GENERATE_TASK))
  ) {
    throw new SettingsError("Choose a supported generation model", "UNSUPPORTED_GENERATE_MODEL")
  }

  // Only the fields the caller sent are written: the chat panel edits the chat pair
  // alone and must not clear the generation pair.
  const generatePair = {
    ...(input.generateProvider ? { generateProvider: input.generateProvider } : {}),
    ...(input.generateModel ? { generateModel: input.generateModel } : {}),
  }

  const [row] = await db
    .insert(appSettings)
    .values({
      userId,
      defaultProvider: input.defaultProvider,
      defaultModel: input.defaultModel,
      ...generatePair,
    })
    .onConflictDoUpdate({
      target: appSettings.userId,
      set: {
        defaultProvider: input.defaultProvider,
        defaultModel: input.defaultModel,
        ...generatePair,
        updatedAt: new Date(),
      },
    })
    .returning()

  return row
}
