import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { cachedSettingsRow, forgetSettingsRows } from "../../core/settings-cache.js"
import { STT_SERVICE_OFF_REASON, sttServiceEnabled } from "../../core/services.js"
import { appSettings, user } from "../../core/database/schema.js"
import {
  getModelList,
  getModelsForTask,
  isModelOfferedFor,
  getModelsForApplication,
  findModel,
  offeredTo,
} from "../../core/llm/catalogue.js"
import type { Voice } from "../../core/tts/voice.js"
import {
  DEVICE_STT_MODEL,
  DEVICE_STT_PROVIDER,
  isDeviceSttModel,
  isServerSttModel,
  LOCAL_TTS_PROVIDER,
  SERVER_TTS_MODEL,
  isLocalProvider,
  type LlmTask,
} from "../../core/llm/models.js"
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
export const TRANSLATE_TASK: LlmTask = "translation"

export const ADMIN_TIER_ID = "__admin_tier__"

async function catalogueDefault(task: LlmTask): Promise<string> {
  const [first] = await getModelsForTask(task)
  return first?.value ?? ""
}

async function defaultTtsModel(provider: string): Promise<string> {
  if (provider === LOCAL_TTS_PROVIDER) return SERVER_TTS_MODEL
  const [first] = await getModelsForApplication("audio-tts")
  return first?.value ?? ""
}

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

function engineProvider(saved: string | null | undefined): string {
  const provider = saved ?? "openrouter"
  return isLocalProvider(provider) ? "openrouter" : provider
}

async function usable(
  provider: string,
  model: string,
  task: LlmTask,
  role: string,
): Promise<boolean> {
  if (!model) return false
  return isLocalProvider(provider) || (await isModelOfferedFor(model, task, role))
}

async function usableTts(provider: string, model: string, role: string): Promise<boolean> {
  if (!model) return false
  if (provider === LOCAL_TTS_PROVIDER) return model === SERVER_TTS_MODEL
  if (isLocalProvider(provider)) return true
  const list = await getModelsForApplication("audio-tts")
  return list.some((m) => m.value === model && offeredTo(m, role))
}

async function defaultSttModel(): Promise<string> {
  return DEVICE_STT_MODEL
}

async function usableStt(model: string, role: string): Promise<boolean> {
  if (!model) return false
  if (isDeviceSttModel(model) || isServerSttModel(model)) return true
  const list = await getModelsForApplication("audio-stt")
  return list.some((m) => m.value === model && offeredTo(m, role))
}

async function userRole(userId: string): Promise<string> {
  const [row] = await db.select({ role: user.role }).from(user).where(eq(user.id, userId)).limit(1)
  return row?.role ?? "user"
}

function settingsRowFor(role: string, userId: string): string {
  return role === "admin" ? ADMIN_TIER_ID : userId
}

async function settingsRow(rowId: string) {
  return cachedSettingsRow(rowId)
}

async function appSelection() {
  const row = await settingsRow(ADMIN_TIER_ID)
  const chatProvider = row?.defaultProvider ?? "openrouter"
  const generateModel = row?.generateModel ?? ""
  const translateModel = row?.translateModel ?? ""
  const ttsProvider = row?.ttsProvider ?? LOCAL_TTS_PROVIDER
  const ttsModel = row?.ttsModel ?? ""
  const sttModel = row?.sttModel ?? ""
  const keep = (model: string, task: LlmTask) => usable("openrouter", model, task, "admin")

  return {
    defaultProvider: chatProvider,
    defaultModel:
      row && (await usable(chatProvider, row.defaultModel, CHAT_TASK, "admin"))
        ? row.defaultModel
        : await catalogueDefault(CHAT_TASK),
    generateProvider: engineProvider(row?.generateProvider),
    generateModel: (await keep(generateModel, GENERATE_TASK))
      ? generateModel
      : await catalogueDefault(GENERATE_TASK),
    translateProvider: engineProvider(row?.translateProvider),
    translateModel: (await keep(translateModel, TRANSLATE_TASK))
      ? translateModel
      : await catalogueDefault(TRANSLATE_TASK),
    ttsProvider,
    ttsModel: (await usableTts(ttsProvider, ttsModel, "admin"))
      ? ttsModel
      : await defaultTtsModel(ttsProvider),
    ttsVoice: row?.ttsVoice ?? null,
    ttsVoiceAlt: row?.ttsVoiceAlt ?? null,
    sttProvider: row?.sttProvider ?? DEVICE_STT_PROVIDER,
    sttModel: (await usableStt(sttModel, "admin")) ? sttModel : await defaultSttModel(),
  }
}

async function inheritedSelection() {
  const app = await appSelection()
  if (!isLocalProvider(app.defaultProvider)) return app
  return {
    ...app,
    defaultProvider: "openrouter",
    defaultModel: await catalogueDefault(CHAT_TASK),
  }
}

export async function getUserSettings(userId: string) {
  const role = await userRole(userId)
  if (role === "admin") return { userId, ...(await appSelection()) }

  const app = await inheritedSelection()
  const own = await settingsRow(userId)
  if (!own) return { userId, ...app }

  const { generateModel, translateModel, ttsProvider, ttsModel, sttModel } = own
  const chat = await usable(own.defaultProvider, own.defaultModel, CHAT_TASK, role)
  const generate = await usable("openrouter", generateModel ?? "", GENERATE_TASK, role)
  const translate = await usable("openrouter", translateModel ?? "", TRANSLATE_TASK, role)
  const tts = await usableTts(ttsProvider, ttsModel ?? "", role)
  const stt = await usableStt(sttModel ?? "", role)

  return {
    userId,
    ...app,
    ...(chat ? { defaultProvider: own.defaultProvider, defaultModel: own.defaultModel } : {}),
    ...(generate && generateModel ? { generateProvider: "openrouter", generateModel } : {}),
    ...(translate && translateModel ? { translateProvider: "openrouter", translateModel } : {}),
    ...(tts && ttsModel
      ? { ttsProvider, ttsModel, ttsVoice: own.ttsVoice, ttsVoiceAlt: own.ttsVoiceAlt }
      : {}),
    ...(stt && sttModel ? { sttProvider: own.sttProvider, sttModel } : {}),
  }
}

async function assertChoosable(
  check: (role: string) => Promise<boolean>,
  role: string,
  what: string,
  code: string,
) {
  if (await check(role)) return
  if (await check("admin")) {
    throw new SettingsError(`That ${what} model is locked for your account.`, "MODEL_LOCKED", 403)
  }
  throw new SettingsError(`Choose a supported ${what} model`, code)
}

async function assertSttServiceOn(sttModel: string, rowId: string): Promise<void> {
  if (!isServerSttModel(sttModel)) return
  if (await sttServiceEnabled()) return
  const stored = await settingsRow(rowId)
  if (stored?.sttModel === sttModel) return
  throw new SettingsError(STT_SERVICE_OFF_REASON, "STT_SERVICE_DISABLED", 409)
}

export async function updateUserSettings(userId: string, input: UpdateSettingsInput) {
  const role = await userRole(userId)
  const app = role === "admin" ? null : await inheritedSelection()

  const chat =
    app?.defaultProvider === input.defaultProvider && app.defaultModel === input.defaultModel
      ? { defaultProvider: input.defaultProvider, defaultModel: "" }
      : { defaultProvider: input.defaultProvider, defaultModel: input.defaultModel }
  if (chat.defaultModel) {
    await assertChoosable(
      (as) => usable(chat.defaultProvider, chat.defaultModel, CHAT_TASK, as),
      role,
      "chat",
      "UNSUPPORTED_MODEL",
    )
  }

  const generateModel =
    app && input.generateModel === app.generateModel ? null : input.generateModel
  if (generateModel) {
    await assertChoosable(
      (as) => isModelOfferedFor(generateModel, GENERATE_TASK, as),
      role,
      "generation",
      "UNSUPPORTED_GENERATE_MODEL",
    )
  }

  const translateModel =
    app && input.translateModel === app.translateModel ? null : input.translateModel || undefined
  if (translateModel) {
    await assertChoosable(
      (as) => isModelOfferedFor(translateModel, TRANSLATE_TASK, as),
      role,
      "translation",
      "UNSUPPORTED_TRANSLATE_MODEL",
    )
  }

  const ttsProvider = input.ttsProvider ?? LOCAL_TTS_PROVIDER
  const sameVoices =
    (input.ttsVoice || null) === app?.ttsVoice && (input.ttsVoiceAlt || null) === app?.ttsVoiceAlt
  const ttsModel =
    ttsProvider === app?.ttsProvider && input.ttsModel === app.ttsModel && sameVoices
      ? null
      : input.ttsModel
  if (ttsModel) {
    await assertChoosable(
      (as) => usableTts(ttsProvider, ttsModel, as),
      role,
      "TTS",
      "UNSUPPORTED_TTS_MODEL",
    )
  }

  const sttModel =
    app && input.sttProvider === app.sttProvider && input.sttModel === app.sttModel
      ? null
      : input.sttModel || undefined
  if (sttModel) {
    await assertChoosable(
      (as) => usableStt(sttModel, as),
      role,
      "transcription",
      "UNSUPPORTED_STT_MODEL",
    )
    await assertSttServiceOn(sttModel, settingsRowFor(role, userId))
  }

  const values = {
    ...chat,
    generateProvider: input.generateProvider,
    generateModel,
    translateProvider: input.translateProvider,
    translateModel,
    ttsProvider: input.ttsProvider,
    ttsModel,
    ttsVoice: input.ttsVoice === undefined ? undefined : input.ttsVoice || null,
    ttsVoiceAlt: input.ttsVoiceAlt === undefined ? undefined : input.ttsVoiceAlt || null,
    sttProvider: input.sttProvider,
    sttModel,
  }
  await db
    .insert(appSettings)
    .values({ userId: settingsRowFor(role, userId), ...values })
    .onConflictDoUpdate({
      target: appSettings.userId,
      set: { ...values, updatedAt: new Date() },
    })
  forgetSettingsRows()
  return getUserSettings(userId)
}

export async function setPersonalSttChoice(
  userId: string,
  input: { provider: string; model: string },
) {
  const role = await userRole(userId)
  if (input.provider === "openrouter" && !(await usableStt(input.model, role))) {
    throw new SettingsError("Choose a supported transcription model", "UNSUPPORTED_STT_MODEL")
  }
  if (input.model) await assertSttServiceOn(input.model, userId)
  const choice = { sttProvider: input.provider, sttModel: input.model || null }

  await db
    .insert(appSettings)
    .values({
      userId,
      defaultProvider: "openrouter",
      defaultModel: await catalogueDefault(CHAT_TASK),
      ...choice,
    })
    .onConflictDoUpdate({
      target: appSettings.userId,
      set: { ...choice, updatedAt: new Date() },
    })
  forgetSettingsRows()
  return choice
}

export async function getSttChoice(userId: string) {
  const role = await userRole(userId)
  const own = role === "admin" ? await settingsRow(userId) : undefined
  if (own?.sttModel) return { sttProvider: own.sttProvider, sttModel: own.sttModel }

  const { sttProvider, sttModel } = await getUserSettings(userId)
  return { sttProvider, sttModel }
}

export async function generationModels(userId: string, task: LlmTask): Promise<string[]> {
  const chain = await getModelList(task)
  const { generateModel } = await getUserSettings(userId)
  if (!generateModel || !chain.includes(generateModel)) return chain
  return [generateModel, ...chain.filter((model) => model !== generateModel)]
}

export async function translationModels(userId: string): Promise<string[]> {
  const chain = await getModelList(TRANSLATE_TASK)
  const { translateModel } = await getUserSettings(userId)
  if (!translateModel || !chain.includes(translateModel)) return chain
  return [translateModel, ...chain.filter((model) => model !== translateModel)]
}

export async function savedChatModel(userId: string, role: string): Promise<string | null> {
  const row = await settingsRow(settingsRowFor(role, userId))
  return row?.defaultModel || null
}
