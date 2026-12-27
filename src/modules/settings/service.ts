import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { cachedSettingsRow, forgetSettingsRows } from "../../core/settings-cache.js"
import { STT_SERVICE_OFF_REASON, sttServiceEnabled } from "../../core/services.js"
import { appSettings, user } from "../../core/database/schema.js"
import {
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
import { TIER_ROLES, pickDefault, tierRowId } from "./tier-defaults.js"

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

export const THINKING_EFFORTS = ["low", "medium", "high"] as const
export type ThinkingEffort = (typeof THINKING_EFFORTS)[number]
const THINKING_DEFAULT: ThinkingEffort = "low"

const THINKING_COLUMN = {
  chat: "defaultThinking",
  generate: "generateThinking",
  translate: "translateThinking",
} as const

export type ThinkingCategory = keyof typeof THINKING_COLUMN

async function catalogueDefault(task: LlmTask, role: string): Promise<string> {
  const models = await getModelsForTask(task)
  return models.find((model) => offeredTo(model, role))?.value ?? ""
}

async function defaultTtsModel(provider: string, role: string): Promise<string> {
  if (provider === LOCAL_TTS_PROVIDER) return SERVER_TTS_MODEL
  const models = await getModelsForApplication("audio-tts")
  return models.find((model) => offeredTo(model, role))?.value ?? ""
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

async function tierRowsFor(role: string) {
  const adminRow = await settingsRow(ADMIN_TIER_ID)
  if (role === "admin") return [adminRow]
  return [await settingsRow(tierRowId(role)), adminRow]
}

type SettingsRow = Awaited<ReturnType<typeof settingsRow>>

function pickThinking(
  rows: SettingsRow[],
  column: (typeof THINKING_COLUMN)[ThinkingCategory],
): ThinkingEffort {
  for (const row of rows) {
    const value = row?.[column]
    if (value && (THINKING_EFFORTS as readonly string[]).includes(value))
      return value as ThinkingEffort
  }
  return THINKING_DEFAULT
}

export async function thinkingFor(
  userId: string,
  category: ThinkingCategory,
): Promise<ThinkingEffort> {
  const rows = await tierRowsFor(await userRole(userId))
  return pickThinking(rows, THINKING_COLUMN[category])
}

type ModelSelectionView = {
  defaultProvider: string
  defaultModel: string
  defaultThinking: ThinkingEffort
  generateProvider: string
  generateModel: string
  generateThinking: ThinkingEffort
  translateProvider: string
  translateModel: string
  translateThinking: ThinkingEffort
  ttsProvider: string
  ttsModel: string
  ttsVoice: string | null
  ttsVoiceAlt: string | null
  sttProvider: string
  sttModel: string
}

async function tierSelection(role: string): Promise<ModelSelectionView> {
  const rows = await tierRowsFor(role)
  const preferred: SettingsRow = rows.find((row) => row) ?? undefined
  const base = role === "admin" ? null : await appSelection()

  const catalogueChat = await catalogueDefault(CHAT_TASK, role)
  const chat = pickDefault(
    await Promise.all(
      rows.map(async (row) => {
        const provider = row?.defaultProvider ?? "openrouter"
        const model = row?.defaultModel ?? ""
        return {
          value: { provider, model },
          model,
          allowed: await usable(provider, model, CHAT_TASK, role),
        }
      }),
    ),
    catalogueChat
      ? { provider: "openrouter", model: catalogueChat }
      : { provider: base?.defaultProvider ?? "openrouter", model: base?.defaultModel ?? "" },
  )

  const catalogueGenerate = await catalogueDefault(GENERATE_TASK, role)
  const generate = pickDefault(
    await Promise.all(
      rows.map(async (row) => {
        const model = row?.generateModel ?? ""
        return {
          value: { provider: engineProvider(row?.generateProvider), model },
          model,
          allowed: await usable("openrouter", model, GENERATE_TASK, role),
        }
      }),
    ),
    catalogueGenerate
      ? { provider: engineProvider(preferred?.generateProvider), model: catalogueGenerate }
      : {
          provider: engineProvider(base?.generateProvider),
          model: base?.generateModel ?? "",
        },
  )

  const catalogueTranslate = await catalogueDefault(TRANSLATE_TASK, role)
  const translate = pickDefault(
    await Promise.all(
      rows.map(async (row) => {
        const model = row?.translateModel ?? ""
        return {
          value: { provider: engineProvider(row?.translateProvider), model },
          model,
          allowed: await usable("openrouter", model, TRANSLATE_TASK, role),
        }
      }),
    ),
    catalogueTranslate
      ? { provider: engineProvider(preferred?.translateProvider), model: catalogueTranslate }
      : {
          provider: engineProvider(base?.translateProvider),
          model: base?.translateModel ?? "",
        },
  )

  const ttsFallbackProvider = preferred?.ttsProvider ?? LOCAL_TTS_PROVIDER
  const catalogueTts = await defaultTtsModel(ttsFallbackProvider, role)
  const tts = pickDefault(
    await Promise.all(
      rows.map(async (row) => {
        const provider = row?.ttsProvider ?? LOCAL_TTS_PROVIDER
        const model = row?.ttsModel ?? ""
        return {
          value: {
            provider,
            model,
            voice: row?.ttsVoice ?? null,
            voiceAlt: row?.ttsVoiceAlt ?? null,
          },
          model,
          allowed: await usableTts(provider, model, role),
        }
      }),
    ),
    catalogueTts
      ? { provider: ttsFallbackProvider, model: catalogueTts, voice: null, voiceAlt: null }
      : {
          provider: base?.ttsProvider ?? LOCAL_TTS_PROVIDER,
          model: base?.ttsModel ?? "",
          voice: base?.ttsVoice ?? null,
          voiceAlt: base?.ttsVoiceAlt ?? null,
        },
  )

  const stt = pickDefault(
    await Promise.all(
      rows.map(async (row) => {
        const model = row?.sttModel ?? ""
        return {
          value: { provider: row?.sttProvider ?? DEVICE_STT_PROVIDER, model },
          model,
          allowed: await usableStt(model, role),
        }
      }),
    ),
    { provider: DEVICE_STT_PROVIDER, model: await defaultSttModel() },
  )

  return {
    defaultProvider: chat.provider,
    defaultModel: chat.model,
    defaultThinking: pickThinking(rows, "defaultThinking"),
    generateProvider: generate.provider,
    generateModel: generate.model,
    generateThinking: pickThinking(rows, "generateThinking"),
    translateProvider: translate.provider,
    translateModel: translate.model,
    translateThinking: pickThinking(rows, "translateThinking"),
    ttsProvider: tts.provider,
    ttsModel: tts.model,
    ttsVoice: tts.voice,
    ttsVoiceAlt: tts.voiceAlt,
    sttProvider: stt.provider,
    sttModel: stt.model,
  }
}

async function appSelection() {
  return tierSelection("admin")
}

async function inheritedSelection(role: string) {
  const app = await tierSelection(role)
  if (!isLocalProvider(app.defaultProvider)) return app
  return {
    ...app,
    defaultProvider: "openrouter",
    defaultModel: await catalogueDefault(CHAT_TASK, role),
  }
}

export async function getUserSettings(userId: string) {
  const role = await userRole(userId)
  if (role === "admin") return { userId, ...(await appSelection()) }

  const app = await inheritedSelection(role)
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

async function stampTierDefaults(input: UpdateSettingsInput) {
  if (!input.tiers) return
  for (const role of TIER_ROLES) {
    const want = input.tiers[role]
    if (!want) continue
    const patch: Record<string, string | null> = {}

    if (want.defaultModel !== undefined) {
      const provider = want.defaultProvider ?? "openrouter"
      const ok = await usable(provider, want.defaultModel, CHAT_TASK, role)
      patch.defaultProvider = ok ? provider : "openrouter"
      patch.defaultModel = ok ? want.defaultModel : ""
      if (want.defaultThinking !== undefined)
        patch.defaultThinking = ok ? want.defaultThinking : null
    }
    if (want.generateModel !== undefined) {
      const ok = await usable("openrouter", want.generateModel, GENERATE_TASK, role)
      patch.generateProvider = engineProvider(want.generateProvider)
      patch.generateModel = ok ? want.generateModel : ""
      if (want.generateThinking !== undefined)
        patch.generateThinking = ok ? want.generateThinking : null
    }
    if (want.translateModel !== undefined) {
      const ok = await usable("openrouter", want.translateModel, TRANSLATE_TASK, role)
      patch.translateProvider = engineProvider(want.translateProvider)
      patch.translateModel = ok ? want.translateModel : ""
      if (want.translateThinking !== undefined)
        patch.translateThinking = ok ? want.translateThinking : null
    }
    if (want.ttsModel !== undefined) {
      const provider = want.ttsProvider ?? LOCAL_TTS_PROVIDER
      const ok = await usableTts(provider, want.ttsModel, role)
      patch.ttsProvider = ok ? provider : LOCAL_TTS_PROVIDER
      patch.ttsModel = ok ? want.ttsModel : ""
      patch.ttsVoice = ok ? (want.ttsVoice ?? null) : null
      patch.ttsVoiceAlt = ok ? (want.ttsVoiceAlt ?? null) : null
    }
    if (want.sttModel !== undefined) {
      const ok = await usableStt(want.sttModel, role)
      patch.sttProvider = ok ? (want.sttProvider ?? DEVICE_STT_PROVIDER) : DEVICE_STT_PROVIDER
      patch.sttModel = ok ? want.sttModel : ""
    }

    if (Object.keys(patch).length === 0) continue
    await db
      .insert(appSettings)
      .values({ userId: tierRowId(role), defaultModel: "", ...patch })
      .onConflictDoUpdate({
        target: appSettings.userId,
        set: { ...patch, updatedAt: new Date() },
      })
  }
}

export async function tierDefaults() {
  const entries = await Promise.all(
    TIER_ROLES.map(async (role) => [role, await inheritedSelection(role)] as const),
  )
  return Object.fromEntries(entries)
}

export async function updateUserSettings(userId: string, input: UpdateSettingsInput) {
  const role = await userRole(userId)
  if (input.tiers && role !== "admin") {
    throw new SettingsError("Only an admin sets account defaults.", "TIER_ADMIN_ONLY", 403)
  }
  const app = role === "admin" ? null : await inheritedSelection(role)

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

  const thinking =
    role === "admin"
      ? {
          defaultThinking: input.defaultThinking,
          generateThinking: input.generateThinking,
          translateThinking: input.translateThinking,
        }
      : {}

  const values = {
    ...chat,
    ...thinking,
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
  await stampTierDefaults(input)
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
      defaultModel: await catalogueDefault(CHAT_TASK, role),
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

async function offeredChain(task: LlmTask, role: string, chosen: string): Promise<string[]> {
  const chain = (await getModelsForTask(task))
    .filter((model) => offeredTo(model, role))
    .map((model) => model.value)

  if (chain.length === 0) return chosen ? [chosen] : []
  if (!chosen || !chain.includes(chosen)) return chain
  return [chosen, ...chain.filter((model) => model !== chosen)]
}

export async function generationModels(userId: string, task: LlmTask): Promise<string[]> {
  const role = await userRole(userId)
  const { generateModel } = await getUserSettings(userId)
  return offeredChain(task, role, generateModel)
}

export async function translationModels(userId: string): Promise<string[]> {
  const role = await userRole(userId)
  const { translateModel } = await getUserSettings(userId)
  return offeredChain(TRANSLATE_TASK, role, translateModel)
}

export async function savedChatModel(userId: string, role: string): Promise<string | null> {
  const row = await settingsRow(settingsRowFor(role, userId))
  return row?.defaultModel || null
}
