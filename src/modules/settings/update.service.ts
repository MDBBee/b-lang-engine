import { db } from "../../core/database/index.js"
import { forgetSettingsRows } from "../../core/settings-cache.js"
import { STT_SERVICE_OFF_REASON, sttServiceEnabled } from "../../core/services.js"
import { appSettings } from "../../core/database/schema.js"
import { isModelOfferedFor } from "../../core/llm/catalogue.js"
import { DEVICE_STT_PROVIDER, isServerSttModel, LOCAL_TTS_PROVIDER } from "../../core/llm/models.js"
import type { UpdateSettingsInput } from "./validation.js"
import { TIER_ROLES, tierRowId } from "./tier-defaults.js"
import {
  SettingsError,
  settingsRow,
  usable,
  CHAT_TASK,
  GENERATE_TASK,
  engineProvider,
  TRANSLATE_TASK,
  usableTts,
  usableStt,
  userRole,
  inheritedSelection,
  settingsRowFor,
  getUserSettings,
  catalogueDefault,
} from "./service.js"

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
