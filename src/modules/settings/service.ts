import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { cachedSettingsRow, forgetSettingsRows } from "../../core/settings-cache.js"
import { appSettings, user } from "../../core/database/schema.js"
import {
  getModelList,
  getModelsForTask,
  isModelEnabledFor,
  isModelOfferedFor,
  getModelsForApplication,
  findModel,
  offeredTo,
} from "../../core/llm/catalogue.js"
import type { Voice } from "../../core/tts/voice.js"
import {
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
/** Translating a lesson. Its own task so it can differ from GENERATE_TASK; see catalogue.ts. */
export const TRANSLATE_TASK: LlmTask = "translation"

export const ADMIN_TIER_ID = "__admin_tier__"
export const PUBLIC_TIER_ID = "__public_tier__"

/**
 * The model to fall back to when nothing is saved, or what is saved cannot be used.
 *
 * Role-aware, because a locked model must not come back as a Pro account's default
 * after their own choice stopped being offerable.
 */
async function catalogueDefault(task: LlmTask, role?: string): Promise<string> {
  const [first] = (await getModelsForTask(task)).filter((model) => offeredTo(model, role))
  return first?.value ?? ""
}

/**
 * The provider decides the default, and the local provider is the default provider:
 * Piper is the only one of them with a voice actually wired to `core/tts/`.
 */
async function defaultTtsModel(
  provider: string = LOCAL_TTS_PROVIDER,
  role?: string,
): Promise<string> {
  if (provider === LOCAL_TTS_PROVIDER) return SERVER_TTS_MODEL
  const [first] = (await getModelsForApplication("audio-tts")).filter((model) =>
    offeredTo(model, role),
  )
  return first?.value ?? ""
}

/**
 * The voice in force for this user's tier.
 *
 * This is what makes the TTS setting mean something: the provider chosen here decides
 * which synthesiser runs, rather than every call going to Piper regardless. The local
 * providers are refused rather than ignored — they are in `TTS_PROVIDERS` through the
 * `LLM_PROVIDERS` spread and serve no speech, so choosing one has to say so instead of
 * playing Piper and looking as though the choice took effect. Neither is named here: the
 * throw is a fallthrough, so any provider that is not `server` or `openrouter` lands on
 * it, and a provider added to the list is refused without touching this function.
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

/**
 * The provider an **engine-run** task reports, which is never a local one.
 *
 * Generation and translation are driven by this engine, and it cannot reach a runtime
 * listening on the visitor's own loopback — only the browser can. A row still holding
 * `ollama` or `lmstudio` for either is therefore reported as `openrouter`.
 *
 * Normalising on **read**, rather than only refusing the next save, is what makes the
 * paired model fall back too: `usable` short-circuits on a local provider, so a saved
 * local model id would otherwise round-trip untouched and reach `apiKeyFor` as though it
 * were an OpenRouter id — which is exactly how `generateTest` came to send
 * `qwen_qwen3.5-4b` to OpenRouter. It also repairs a row saved before this rule existed,
 * so nobody has to re-save to get test generation working again.
 *
 * Chat and TTS are deliberately not normalised: chat has a real browser-side local path
 * (`chatbot/service.ts#prepareLocalChat`), and a local TTS provider is refused loudly
 * with a 501 in `ttsVoiceFor`.
 */
function engineProvider(saved: string | null | undefined): string {
  const provider = saved ?? "openrouter"
  return isLocalProvider(provider) ? "openrouter" : provider
}

async function usable(
  provider: string,
  model: string,
  task: LlmTask,
  role?: string,
): Promise<boolean> {
  if (!model) return false
  return isLocalProvider(provider) || (await isModelOfferedFor(model, task, role))
}

async function usableTts(provider: string, model: string, role?: string): Promise<boolean> {
  if (!model) return false
  if (provider === LOCAL_TTS_PROVIDER) return model === SERVER_TTS_MODEL
  if (isLocalProvider(provider)) return true
  const list = await getModelsForApplication("audio-tts")
  return list.some((m) => m.value === model && offeredTo(m, role))
}

/**
 * The transcription model to fall back to when nothing is saved or the saved one is gone.
 *
 * The catalogue's first `audio-stt` row. `modules/transcribe/service.ts` keeps its own
 * hardcoded last resort for the case where the catalogue holds none at all, so the
 * feature still works unconfigured.
 */
async function defaultSttModel(role?: string): Promise<string> {
  const [first] = (await getModelsForApplication("audio-stt")).filter((model) =>
    offeredTo(model, role),
  )
  return first?.value ?? ""
}

/**
 * Whether a saved transcription model is still offered.
 *
 * Checked against the `audio-stt` application, never against task eligibility: `verify.ts`
 * probes a model with chat inference, which a transcription model fails by being one, so
 * `isModelOfferedFor` would refuse every STT model there is. The bundled local model is
 * in neither place and is answered before the catalogue is consulted at all.
 */
async function usableStt(model: string, role?: string): Promise<boolean> {
  if (!model) return false
  // The bundled recognizer has no catalogue row and no API key, exactly as Piper has
  // none — so it is answered here rather than looked up. Without this the saved choice
  // would be replaced by `defaultSttModel` on every read and refused on every save,
  // which is a silent revert rather than an error.
  // `browser` and the bundled recognizer are both choices with no catalogue row and no
  // API key, so they are answered here. Without this a saved choice would be replaced by
  // `defaultSttModel` on every read and refused on every save - a silent revert.
  if (isDeviceSttModel(model) || isServerSttModel(model)) return true
  const list = await getModelsForApplication("audio-stt")
  return list.some((m) => m.value === model && offeredTo(m, role))
}

async function userRole(userId: string): Promise<string> {
  const [row] = await db.select({ role: user.role }).from(user).where(eq(user.id, userId)).limit(1)
  return row?.role ?? "user"
}

function tierIdForRole(role: string): string {
  return role === "admin" ? ADMIN_TIER_ID : PUBLIC_TIER_ID
}

/**
 * Which `app_settings` row holds this person's choices.
 *
 * A `pro` account gets a row of its own, keyed by the real user id — choosing a model is
 * the point of the tier, and a shared `__pro_tier__` row would mean one pro's choice
 * changed every other pro's. `user` and `admin` keep their tier rows: a plain user
 * chooses nothing, and the admin row is the one Model placement edits.
 */
function settingsRowFor(role: string, userId: string): string {
  return role === "pro" ? userId : tierIdForRole(role)
}

/**
 * One `app_settings` row, from `core/settings-cache.ts`.
 *
 * Kept as a named function rather than calling the cache directly at each site: this is
 * the only place the row is fetched, so it is the only place that would have to change if
 * the cache went away.
 */
async function settingsRow(rowId: string) {
  return cachedSettingsRow(rowId)
}

export async function getUserSettings(userId: string) {
  const role = await userRole(userId)
  // A pro who has not chosen yet inherits the public tier rather than the bare catalogue
  // order: that is what they were already using the moment before they were upgraded.
  const settings =
    (await settingsRow(settingsRowFor(role, userId))) ??
    (role === "pro" ? await settingsRow(PUBLIC_TIER_ID) : undefined)

  if (!settings) {
    return {
      userId,
      defaultProvider: "openrouter",
      defaultModel: await catalogueDefault(CHAT_TASK, role),
      generateProvider: "openrouter",
      generateModel: await catalogueDefault(GENERATE_TASK, role),
      translateProvider: "openrouter",
      translateModel: await catalogueDefault(TRANSLATE_TASK, role),
      ttsProvider: LOCAL_TTS_PROVIDER,
      ttsModel: await defaultTtsModel(LOCAL_TTS_PROVIDER, role),
      ttsVoice: null,
      ttsVoiceAlt: null,
      sttProvider: DEVICE_STT_PROVIDER,
      sttModel: await defaultSttModel(role),
    }
  }

  const savedGenerateModel = settings.generateModel ?? ""
  const savedTranslateModel = settings.translateModel ?? ""
  const savedTtsModel = settings.ttsModel ?? ""
  const generateProvider = engineProvider(settings.generateProvider)
  const translateProvider = engineProvider(settings.translateProvider)

  return {
    ...settings,
    userId,
    defaultModel: (await usable(settings.defaultProvider, settings.defaultModel, CHAT_TASK, role))
      ? settings.defaultModel
      : await catalogueDefault(CHAT_TASK, role),
    // Listed after the spread on purpose: `...settings` carries the saved provider, and
    // leaving it through would hand the view `lmstudio` with a cloud model beside it.
    generateProvider,
    translateProvider,
    generateModel: (await usable(generateProvider, savedGenerateModel, GENERATE_TASK, role))
      ? savedGenerateModel
      : await catalogueDefault(GENERATE_TASK, role),
    translateModel: (await usable(translateProvider, savedTranslateModel, TRANSLATE_TASK, role))
      ? savedTranslateModel
      : await catalogueDefault(TRANSLATE_TASK, role),
    ttsModel: (await usableTts(settings.ttsProvider ?? LOCAL_TTS_PROVIDER, savedTtsModel, role))
      ? savedTtsModel
      : await defaultTtsModel(settings.ttsProvider ?? LOCAL_TTS_PROVIDER, role),
    sttModel: (await usableStt(settings.sttModel ?? "", role))
      ? (settings.sttModel ?? "")
      : await defaultSttModel(role),
  }
}

/**
 * Both model tiers, as Model Placement edits them.
 *
 * `role` scopes what comes back: a **pro** is sent `admin: null`, because their own models
 * replaced the tier panel for them and an admin's placement is neither theirs to read nor
 * to write. Called with no role (the admin write path) it returns everything.
 */
export async function getModelPlacement(role?: string) {
  // Through `settingsRow`, so these share the cache with `getUserSettings` instead of
  // repeating its query: the settings page reads both paths on one load.
  const adminRow = await settingsRow(ADMIN_TIER_ID)
  const publicRow = await settingsRow(PUBLIC_TIER_ID)

  async function toProfile(row: typeof adminRow) {
    if (!row) {
      return {
        defaultProvider: "openrouter",
        defaultModel: await catalogueDefault(CHAT_TASK),
        generateProvider: "openrouter",
        generateModel: await catalogueDefault(GENERATE_TASK),
        translateProvider: "openrouter",
        translateModel: await catalogueDefault(TRANSLATE_TASK),
        ttsProvider: LOCAL_TTS_PROVIDER,
        ttsModel: await defaultTtsModel(),
        ttsVoice: null,
        ttsVoiceAlt: null,
        sttProvider: DEVICE_STT_PROVIDER,
        sttModel: await defaultSttModel(),
      }
    }
    const savedGenerateModel = row.generateModel ?? ""
    const savedTranslateModel = row.translateModel ?? ""
    const savedTtsModel = row.ttsModel ?? ""
    // Same rule as `getUserSettings`: neither of these tasks can run on a local runtime.
    const generateProvider = engineProvider(row.generateProvider)
    const translateProvider = engineProvider(row.translateProvider)
    return {
      defaultProvider: row.defaultProvider,
      defaultModel: (await usable(row.defaultProvider, row.defaultModel, CHAT_TASK))
        ? row.defaultModel
        : await catalogueDefault(CHAT_TASK),
      generateProvider,
      generateModel: (await usable(generateProvider, savedGenerateModel, GENERATE_TASK))
        ? savedGenerateModel
        : await catalogueDefault(GENERATE_TASK),
      translateProvider,
      translateModel: (await usable(translateProvider, savedTranslateModel, TRANSLATE_TASK))
        ? savedTranslateModel
        : await catalogueDefault(TRANSLATE_TASK),
      ttsProvider: row.ttsProvider ?? LOCAL_TTS_PROVIDER,
      ttsModel: (await usableTts(row.ttsProvider ?? LOCAL_TTS_PROVIDER, savedTtsModel))
        ? savedTtsModel
        : await defaultTtsModel(row.ttsProvider ?? LOCAL_TTS_PROVIDER),
      ttsVoice: row.ttsVoice,
      ttsVoiceAlt: row.ttsVoiceAlt,
      sttProvider: engineProvider(row.sttProvider),
      sttModel: (await usableStt(row.sttModel ?? "")) ? row.sttModel! : await defaultSttModel(),
    }
  }

  return {
    admin: role === "pro" ? null : await toProfile(adminRow),
    public: await toProfile(publicRow),
  }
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
      data.translateProvider === "openrouter" &&
      data.translateModel &&
      !(await isModelEnabledFor(data.translateModel, TRANSLATE_TASK))
    ) {
      throw new SettingsError("Choose a supported translation model", "UNSUPPORTED_TRANSLATE_MODEL")
    }
    if (
      data.ttsModel &&
      !(await usableTts(data.ttsProvider ?? LOCAL_TTS_PROVIDER, data.ttsModel))
    ) {
      throw new SettingsError("Choose a supported TTS model", "UNSUPPORTED_TTS_MODEL")
    }
    if (data.sttModel && !(await usableStt(data.sttModel))) {
      throw new SettingsError("Choose a supported transcription model", "UNSUPPORTED_STT_MODEL")
    }
    const generatePair = {
      ...(data.generateProvider ? { generateProvider: data.generateProvider } : {}),
      ...(data.generateModel ? { generateModel: data.generateModel } : {}),
    }
    const translatePair = {
      ...(data.translateProvider ? { translateProvider: data.translateProvider } : {}),
      ...(data.translateModel ? { translateModel: data.translateModel } : {}),
    }
    // Voices test `!== undefined`, not truthiness: an empty choice means "let the
    // provider pick" and has to be able to clear a voice already saved.
    const ttsPair = {
      ...(data.ttsProvider ? { ttsProvider: data.ttsProvider } : {}),
      ...(data.ttsModel ? { ttsModel: data.ttsModel } : {}),
      ...(data.ttsVoice !== undefined ? { ttsVoice: data.ttsVoice || null } : {}),
      ...(data.ttsVoiceAlt !== undefined ? { ttsVoiceAlt: data.ttsVoiceAlt || null } : {}),
    }
    const sttPair = {
      ...(data.sttProvider ? { sttProvider: data.sttProvider } : {}),
      ...(data.sttModel ? { sttModel: data.sttModel } : {}),
    }
    await db
      .insert(appSettings)
      .values({
        userId: tierId,
        defaultProvider: data.defaultProvider,
        defaultModel: data.defaultModel,
        ...generatePair,
        ...translatePair,
        ...ttsPair,
        ...sttPair,
      })
      .onConflictDoUpdate({
        target: appSettings.userId,
        set: {
          defaultProvider: data.defaultProvider,
          defaultModel: data.defaultModel,
          ...generatePair,
          ...translatePair,
          ...ttsPair,
          ...sttPair,
          updatedAt: new Date(),
        },
      })
    // Inside `write`, per tier: the admin row lands before the public tier is validated,
    // and an unsupported public model throws between the two. Cleared once at the end, a
    // written admin tier would stay invisible for the full hour.
    forgetSettingsRows()
  }
  await write(ADMIN_TIER_ID, input.admin)
  // **Speech conversion is app-wide, so the Admin tier's value is written to both.** The
  // settings page draws one STT field, under the Admin tier, and no Public one — which is
  // right, because this is the app's mechanism and not a tier's, as the gear beside the
  // microphone has always presented it. Taking it from `input.admin` is what makes that
  // single field mean "everybody" rather than "admins only"; leaving the public tier to
  // its own value would freeze every learner on whatever was last saved, with no control
  // anywhere to change it. An admin's *personal* override lives in their own row instead
  // and is untouched by this — see `setPersonalSttChoice`.
  await write(PUBLIC_TIER_ID, {
    ...input.public,
    sttProvider: input.admin.sttProvider,
    sttModel: input.admin.sttModel,
  })
  return getModelPlacement()
}

export async function updateUserSettings(userId: string, input: UpdateSettingsInput) {
  const role = await userRole(userId)
  const tierId = settingsRowFor(role, userId)
  // Checked with the caller's role, so a Pro account cannot save a locked model by
  // posting its id: the picker filter is the convenience, this is the rule.
  if (
    input.defaultProvider === "openrouter" &&
    !(await isModelOfferedFor(input.defaultModel, CHAT_TASK, role))
  ) {
    throw new SettingsError("Choose a supported chat model", "UNSUPPORTED_MODEL")
  }
  if (
    input.generateProvider === "openrouter" &&
    input.generateModel &&
    !(await isModelOfferedFor(input.generateModel, GENERATE_TASK, role))
  ) {
    throw new SettingsError("Choose a supported generation model", "UNSUPPORTED_GENERATE_MODEL")
  }
  if (
    input.translateProvider === "openrouter" &&
    input.translateModel &&
    !(await isModelOfferedFor(input.translateModel, TRANSLATE_TASK, role))
  ) {
    throw new SettingsError("Choose a supported translation model", "UNSUPPORTED_TRANSLATE_MODEL")
  }
  if (
    input.ttsModel &&
    !(await usableTts(input.ttsProvider ?? LOCAL_TTS_PROVIDER, input.ttsModel, role))
  ) {
    throw new SettingsError("Choose a supported TTS model", "UNSUPPORTED_TTS_MODEL")
  }
  const generatePair = {
    ...(input.generateProvider ? { generateProvider: input.generateProvider } : {}),
    ...(input.generateModel ? { generateModel: input.generateModel } : {}),
  }
  const translatePair = {
    ...(input.translateProvider ? { translateProvider: input.translateProvider } : {}),
    ...(input.translateModel ? { translateModel: input.translateModel } : {}),
  }
  const ttsPair = {
    ...(input.ttsProvider ? { ttsProvider: input.ttsProvider } : {}),
    ...(input.ttsModel ? { ttsModel: input.ttsModel } : {}),
    ...(input.ttsVoice !== undefined ? { ttsVoice: input.ttsVoice || null } : {}),
    ...(input.ttsVoiceAlt !== undefined ? { ttsVoiceAlt: input.ttsVoiceAlt || null } : {}),
  }
  // A Pro's first save must not quietly reset what they were already using. With no row
  // of their own, `getUserSettings` inherits the public tier, so that row — not the
  // column defaults — is what the fields this request left out should keep. Without it,
  // saving a chat model in the chat panel moved their voice from free local Piper to a
  // cloud model that bills per character, and dropped the admin's chosen voices.
  const seed =
    (await settingsRow(tierId)) ?? (role === "pro" ? await settingsRow(PUBLIC_TIER_ID) : undefined)

  const [row] = await db
    .insert(appSettings)
    .values({
      userId: tierId,
      defaultProvider: input.defaultProvider,
      defaultModel: input.defaultModel,
      generateProvider: input.generateProvider ?? seed?.generateProvider ?? "openrouter",
      generateModel: input.generateModel ?? seed?.generateModel ?? null,
      translateProvider: input.translateProvider ?? seed?.translateProvider ?? "openrouter",
      // `||`, not `??`: an empty choice must not be stored as a model id.
      translateModel: input.translateModel || (seed?.translateModel ?? null),
      ttsProvider: input.ttsProvider ?? seed?.ttsProvider ?? LOCAL_TTS_PROVIDER,
      ttsModel: input.ttsModel ?? seed?.ttsModel ?? null,
      ttsVoice: input.ttsVoice !== undefined ? input.ttsVoice || null : (seed?.ttsVoice ?? null),
      ttsVoiceAlt:
        input.ttsVoiceAlt !== undefined ? input.ttsVoiceAlt || null : (seed?.ttsVoiceAlt ?? null),
    })
    .onConflictDoUpdate({
      target: appSettings.userId,
      set: {
        defaultProvider: input.defaultProvider,
        defaultModel: input.defaultModel,
        ...generatePair,
        ...translatePair,
        ...ttsPair,
        updatedAt: new Date(),
      },
    })
    .returning()
  forgetSettingsRows()
  return row
}

/**
 * One admin's own answer to "how is speech converted", as the gear beside the mic sets it.
 *
 * **Personal, and only an admin has one.** The two places this is chosen mean different
 * things on purpose: `/app/settings` writes the *tier* rows and so sets the app-wide
 * mechanism for everybody, while the gear sits at the point of use and is a preference —
 * an admin may transcribe their own chat with a model nobody else is given, and another
 * admin is unaffected, which the shared `__admin_tier__` row cannot express. Pro and
 * ordinary accounts see the gear read-only, so they never reach here.
 *
 * Upserted rather than updated because an admin who has never chosen has no row of their
 * own, and `defaultModel` is NOT NULL.
 */
export async function setPersonalSttChoice(
  userId: string,
  input: { provider: string; model: string },
) {
  if (input.provider === "openrouter" && !(await usableStt(input.model))) {
    throw new SettingsError("Choose a supported transcription model", "UNSUPPORTED_STT_MODEL")
  }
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

/**
 * How *this* person's speech is converted: their own choice if they have one, else the app's.
 *
 * The single resolver for the gear's read and for the transcription itself, so the row the
 * menu ticks is always the row that does the work. An admin is the only role that can hold
 * a personal choice — for everyone else `getUserSettings` already resolves the tier, which
 * is the app-wide answer. Read before `getUserSettings` rather than merged after it, because
 * for an admin that function reads the **shared** `__admin_tier__` row and would therefore
 * hand back another admin's setting as if it were theirs.
 */
export async function getSttChoice(userId: string) {
  const role = await userRole(userId)
  if (role === "admin") {
    const own = await settingsRow(userId)
    if (own?.sttModel) return { sttProvider: own.sttProvider, sttModel: own.sttModel }
  }

  // Everyone else reads the **tier** row rather than their own, and a Pro is why. A Pro's
  // own row holds their personal chat and generation models, so `getUserSettings` would
  // answer from there — but speech conversion is not theirs to choose, and their row's
  // copy of it is only ever whatever was written before this was app-wide. Reading the
  // tier is what makes an admin's save in Model Placement actually reach them.
  const tier = await settingsRow(tierIdForRole(role))
  if (tier?.sttModel) return { sttProvider: tier.sttProvider, sttModel: tier.sttModel }

  const { sttProvider, sttModel } = await getUserSettings(userId)
  return { sttProvider, sttModel }
}

export async function generationModels(userId: string, task: LlmTask): Promise<string[]> {
  const chain = await getModelList(task)
  const { generateModel } = await getUserSettings(userId)
  if (!generateModel || !chain.includes(generateModel)) return chain
  return [generateModel, ...chain.filter((model) => model !== generateModel)]
}

/**
 * The models that may translate a lesson, this user's choice first.
 *
 * Separate from `generationModels` because it reads its own setting: a lesson's English
 * may come from a different model than its questions do, which is what
 * `app_settings.translateModel` exists for. The Generate model is deliberately not
 * consulted. The list is empty only if no catalogue model can return JSON schema at all,
 * and the caller reports that rather than guessing.
 */
export async function translationModels(userId: string): Promise<string[]> {
  const chain = await getModelList(TRANSLATE_TASK)
  const { translateModel } = await getUserSettings(userId)
  if (!translateModel || !chain.includes(translateModel)) return chain
  return [translateModel, ...chain.filter((model) => model !== translateModel)]
}

/**
 * The chat model saved for this user, before `getUserSettings` substitutes a usable one.
 *
 * `getUserSettings` silently replaces a saved model that is no longer offered for the
 * task — withdrawn from the catalogue, opted out of chat, or Pro-locked. The chatbot
 * compares the two so it can say which model is actually answering.
 */
export async function savedChatModel(userId: string, role: string): Promise<string | null> {
  const row =
    (await settingsRow(settingsRowFor(role, userId))) ??
    (role === "pro" ? await settingsRow(PUBLIC_TIER_ID) : undefined)
  return row?.defaultModel ?? null
}
