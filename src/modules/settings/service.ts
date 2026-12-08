import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { appSettings, user } from "../../core/database/schema.js"
import {
  getModelList,
  isModelEnabledFor,
  getModelsForApplication,
  findModel,
} from "../../core/llm/catalogue.js"
import type { Voice } from "../../core/tts/voice.js"
import { LOCAL_TTS_PROVIDER, SERVER_TTS_MODEL, type LlmTask } from "../../core/llm/models.js"
import type { UpdateSettingsInput } from "./validation.js"

export class SettingsError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400,
  ) {
    super(message)
    this.name = "SettingsError"
  }
}

export const CHAT_TASK: LlmTask = "chatbot"
export const GENERATE_TASK: LlmTask = "taxi-exam"

export const ADMIN_TIER_ID = "__admin_tier__"
export const PUBLIC_TIER_ID = "__public_tier__"

async function catalogueDefault(task: LlmTask): Promise<string> {
  const [first] = await getModelList(task)
  return first ?? ""
}

/**
 * The provider decides the default, and the local provider is the default provider:
 * Piper is the only one of them with a voice actually wired to `core/tts/`.
 */
async function defaultTtsModel(provider: string = LOCAL_TTS_PROVIDER): Promise<string> {
  if (provider === LOCAL_TTS_PROVIDER) return SERVER_TTS_MODEL
  const [first] = await getModelsForApplication("audio-tts")
  return first?.value ?? ""
}

/**
 * The voice in force for this user's tier.
 *
 * This is what makes the TTS setting mean something: the provider chosen here decides
 * which synthesiser runs, rather than every call going to Piper regardless. Ollama is
 * refused rather than ignored — it is in `TTS_PROVIDERS` through the `LLM_PROVIDERS`
 * spread and serves no speech, so choosing it has to say so instead of playing Piper
 * and looking as though the choice took effect.
 */
/**
 * The wire format to ask a speech model for.
 *
 * mp3 where the model offers it, because it is a tenth the size of PCM over the wire.
 * A model that offers only PCM (HeyGen) is still usable: the samples get a WAV header.
 * mp3 is the fallback for a model that declares nothing, which is what an unverified
 * model looks like.
 */
function preferredFormat(declared: { formats?: string[] } | null | undefined): "mp3" | "pcm" {
  const formats = declared?.formats ?? []
  if (formats.includes("mp3")) return "mp3"
  return formats.includes("pcm") ? "pcm" : "mp3"
}

export async function ttsVoiceFor(userId: string): Promise<Voice> {
  const settings = await getUserSettings(userId)
  const { ttsProvider, ttsModel } = settings
  const provider = ttsProvider ?? LOCAL_TTS_PROVIDER

  if (provider === LOCAL_TTS_PROVIDER) return { provider: "server" }

  if (provider === "openrouter" && ttsModel) {
    const model = await findModel(ttsModel)
    return {
      provider: "openrouter",
      model: ttsModel,
      label: model?.label ?? ttsModel,
      // Order matters: the first voice reads an announcement or the first speaker.
      voices: [settings.ttsVoice ?? "", settings.ttsVoiceAlt ?? ""].filter(Boolean),
      format: preferredFormat(model?.declaredTtsParams as { formats?: string[] } | null),
    }
  }

  throw new SettingsError(
    `"${provider}" cannot produce speech. Ask an admin to choose another TTS model in Settings.`,
    "TTS_PROVIDER_UNAVAILABLE",
    501,
  )
}

async function usable(provider: string, model: string, task: LlmTask): Promise<boolean> {
  if (!model) return false
  return provider === "ollama" || (await isModelEnabledFor(model, task))
}

async function usableTts(provider: string, model: string): Promise<boolean> {
  if (!model) return false
  if (provider === LOCAL_TTS_PROVIDER) return model === SERVER_TTS_MODEL
  if (provider === "ollama") return true
  const list = await getModelsForApplication("audio-tts")
  return list.some((m) => m.value === model)
}

async function userRole(userId: string): Promise<string> {
  const [row] = await db.select({ role: user.role }).from(user).where(eq(user.id, userId)).limit(1)
  return row?.role ?? "user"
}

function tierIdForRole(role: string): string {
  return role === "admin" ? ADMIN_TIER_ID : PUBLIC_TIER_ID
}

export async function getUserSettings(userId: string) {
  const tierId = tierIdForRole(await userRole(userId))
  const [settings] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.userId, tierId))
    .limit(1)

  if (!settings) {
    return {
      userId,
      defaultProvider: "openrouter",
      defaultModel: await catalogueDefault(CHAT_TASK),
      generateProvider: "openrouter",
      generateModel: await catalogueDefault(GENERATE_TASK),
      ttsProvider: LOCAL_TTS_PROVIDER,
      ttsModel: await defaultTtsModel(),
      ttsVoice: null,
      ttsVoiceAlt: null,
    }
  }

  const savedGenerateModel = settings.generateModel ?? ""
  const savedTtsModel = settings.ttsModel ?? ""

  return {
    ...settings,
    defaultModel: (await usable(settings.defaultProvider, settings.defaultModel, CHAT_TASK))
      ? settings.defaultModel
      : await catalogueDefault(CHAT_TASK),
    generateModel: (await usable(settings.generateProvider, savedGenerateModel, GENERATE_TASK))
      ? savedGenerateModel
      : await catalogueDefault(GENERATE_TASK),
    ttsModel: (await usableTts(settings.ttsProvider ?? LOCAL_TTS_PROVIDER, savedTtsModel))
      ? savedTtsModel
      : await defaultTtsModel(settings.ttsProvider ?? LOCAL_TTS_PROVIDER),
  }
}

export async function getModelPlacement() {
  const [adminRow] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .limit(1)
  const [publicRow] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.userId, PUBLIC_TIER_ID))
    .limit(1)

  async function toProfile(row: typeof adminRow) {
    if (!row) {
      return {
        defaultProvider: "openrouter",
        defaultModel: await catalogueDefault(CHAT_TASK),
        generateProvider: "openrouter",
        generateModel: await catalogueDefault(GENERATE_TASK),
        ttsProvider: LOCAL_TTS_PROVIDER,
        ttsModel: await defaultTtsModel(),
        ttsVoice: null,
        ttsVoiceAlt: null,
      }
    }
    const savedGenerateModel = row.generateModel ?? ""
    const savedTtsModel = row.ttsModel ?? ""
    return {
      defaultProvider: row.defaultProvider,
      defaultModel: (await usable(row.defaultProvider, row.defaultModel, CHAT_TASK))
        ? row.defaultModel
        : await catalogueDefault(CHAT_TASK),
      generateProvider: row.generateProvider,
      generateModel: (await usable(row.generateProvider, savedGenerateModel, GENERATE_TASK))
        ? savedGenerateModel
        : await catalogueDefault(GENERATE_TASK),
      ttsProvider: row.ttsProvider ?? LOCAL_TTS_PROVIDER,
      ttsModel: (await usableTts(row.ttsProvider ?? LOCAL_TTS_PROVIDER, savedTtsModel))
        ? savedTtsModel
        : await defaultTtsModel(row.ttsProvider ?? LOCAL_TTS_PROVIDER),
      ttsVoice: row.ttsVoice,
      ttsVoiceAlt: row.ttsVoiceAlt,
    }
  }

  return { admin: await toProfile(adminRow), public: await toProfile(publicRow) }
}

export async function updateModelPlacement(input: {
  admin: UpdateSettingsInput
  public: UpdateSettingsInput
}) {
  async function write(tierId: string, data: UpdateSettingsInput) {
    if (
      data.defaultProvider === "openrouter" &&
      !(await isModelEnabledFor(data.defaultModel, CHAT_TASK))
    ) {
      throw new SettingsError("Choose a supported chat model", "UNSUPPORTED_MODEL")
    }
    if (
      data.generateProvider === "openrouter" &&
      data.generateModel &&
      !(await isModelEnabledFor(data.generateModel, GENERATE_TASK))
    ) {
      throw new SettingsError("Choose a supported generation model", "UNSUPPORTED_GENERATE_MODEL")
    }
    if (
      data.ttsModel &&
      !(await usableTts(data.ttsProvider ?? LOCAL_TTS_PROVIDER, data.ttsModel))
    ) {
      throw new SettingsError("Choose a supported TTS model", "UNSUPPORTED_TTS_MODEL")
    }
    const generatePair = {
      ...(data.generateProvider ? { generateProvider: data.generateProvider } : {}),
      ...(data.generateModel ? { generateModel: data.generateModel } : {}),
    }
    // Voices test `!== undefined`, not truthiness: an empty choice means "let the
    // provider pick" and has to be able to clear a voice already saved.
    const ttsPair = {
      ...(data.ttsProvider ? { ttsProvider: data.ttsProvider } : {}),
      ...(data.ttsModel ? { ttsModel: data.ttsModel } : {}),
      ...(data.ttsVoice !== undefined ? { ttsVoice: data.ttsVoice || null } : {}),
      ...(data.ttsVoiceAlt !== undefined ? { ttsVoiceAlt: data.ttsVoiceAlt || null } : {}),
    }
    await db
      .insert(appSettings)
      .values({
        userId: tierId,
        defaultProvider: data.defaultProvider,
        defaultModel: data.defaultModel,
        ...generatePair,
        ...ttsPair,
      })
      .onConflictDoUpdate({
        target: appSettings.userId,
        set: {
          defaultProvider: data.defaultProvider,
          defaultModel: data.defaultModel,
          ...generatePair,
          ...ttsPair,
          updatedAt: new Date(),
        },
      })
  }
  await write(ADMIN_TIER_ID, input.admin)
  await write(PUBLIC_TIER_ID, input.public)
  return getModelPlacement()
}

export async function updateUserSettings(userId: string, input: UpdateSettingsInput) {
  const tierId = tierIdForRole(await userRole(userId))
  if (
    input.defaultProvider === "openrouter" &&
    !(await isModelEnabledFor(input.defaultModel, CHAT_TASK))
  ) {
    throw new SettingsError("Choose a supported chat model", "UNSUPPORTED_MODEL")
  }
  if (
    input.generateProvider === "openrouter" &&
    input.generateModel &&
    !(await isModelEnabledFor(input.generateModel, GENERATE_TASK))
  ) {
    throw new SettingsError("Choose a supported generation model", "UNSUPPORTED_GENERATE_MODEL")
  }
  if (
    input.ttsModel &&
    !(await usableTts(input.ttsProvider ?? LOCAL_TTS_PROVIDER, input.ttsModel))
  ) {
    throw new SettingsError("Choose a supported TTS model", "UNSUPPORTED_TTS_MODEL")
  }
  const generatePair = {
    ...(input.generateProvider ? { generateProvider: input.generateProvider } : {}),
    ...(input.generateModel ? { generateModel: input.generateModel } : {}),
  }
  const ttsPair = {
    ...(input.ttsProvider ? { ttsProvider: input.ttsProvider } : {}),
    ...(input.ttsModel ? { ttsModel: input.ttsModel } : {}),
    ...(input.ttsVoice !== undefined ? { ttsVoice: input.ttsVoice || null } : {}),
    ...(input.ttsVoiceAlt !== undefined ? { ttsVoiceAlt: input.ttsVoiceAlt || null } : {}),
  }
  const [row] = await db
    .insert(appSettings)
    .values({
      userId: tierId,
      defaultProvider: input.defaultProvider,
      defaultModel: input.defaultModel,
      ...generatePair,
      ...ttsPair,
    })
    .onConflictDoUpdate({
      target: appSettings.userId,
      set: {
        defaultProvider: input.defaultProvider,
        defaultModel: input.defaultModel,
        ...generatePair,
        ...ttsPair,
        updatedAt: new Date(),
      },
    })
    .returning()
  return row
}

export async function generationModels(userId: string, task: LlmTask): Promise<string[]> {
  const chain = await getModelList(task)
  const { generateModel } = await getUserSettings(userId)
  if (!generateModel || !chain.includes(generateModel)) return chain
  return [generateModel, ...chain.filter((model) => model !== generateModel)]
}
