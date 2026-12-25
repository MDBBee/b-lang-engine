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
/** Translating a lesson. Its own task so it can differ from GENERATE_TASK; see catalogue.ts. */
export const TRANSLATE_TASK: LlmTask = "translation"

/** The app-wide row: the one model selection an admin makes for everybody. */
export const ADMIN_TIER_ID = "__admin_tier__"

/**
 * The model to fall back to when an admin has selected none, or the one selected is gone.
 *
 * Locks are not consulted: they say who may *choose* a model, and this is the app choosing.
 */
async function catalogueDefault(task: LlmTask): Promise<string> {
  const [first] = await getModelsForTask(task)
  return first?.value ?? ""
}

/**
 * The provider decides the default, and the local provider is the default provider:
 * Piper is the only one of them with a voice actually wired to `core/tts/`.
 */
async function defaultTtsModel(provider: string): Promise<string> {
  if (provider === LOCAL_TTS_PROVIDER) return SERVER_TTS_MODEL
  const [first] = await getModelsForApplication("audio-tts")
  return first?.value ?? ""
}

/**
 * The voice in force for this user.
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

/**
 * The transcription model to fall back to when nothing is saved or the saved one is gone.
 *
 * **The browser, deliberately, and not the catalogue's first `audio-stt` row** — which is
 * what this used to answer. That meant anybody who had never opened the gear was silently
 * pointed at a cloud model: billed per recording, for the one part of the app where the
 * free option is also the better one, since the browser shows words as they are spoken.
 * Measured on this database before the change: two accounts that had chosen nothing were
 * resolved to `fish-audio/transcribe-2-pro:free`.
 *
 * So the default is now free, local to the visitor, and nobody's bill. A cloud model is
 * still reached when somebody picks one, and `modules/transcribe/service.ts` still falls
 * through to one for a browser that cannot recognise speech itself — which is the case this
 * default could not have served anyway.
 */
async function defaultSttModel(): Promise<string> {
  return DEVICE_STT_MODEL
}

/**
 * Whether a saved transcription model is still offered.
 *
 * Checked against the `audio-stt` application, never against task eligibility: `verify.ts`
 * probes a model with chat inference, which a transcription model fails by being one, so
 * `isModelOfferedFor` would refuse every STT model there is. The bundled local model is
 * in neither place and is answered before the catalogue is consulted at all.
 */
async function usableStt(model: string, role: string): Promise<boolean> {
  if (!model) return false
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

/** Which `app_settings` row a save writes: an admin edits the app's, anyone else their own. */
function settingsRowFor(role: string, userId: string): string {
  return role === "admin" ? ADMIN_TIER_ID : userId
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

/**
 * The selection an admin made for the app, with anything unusable replaced.
 *
 * It applies to everyone who has not chosen for themselves, whether or not the models in
 * it are locked against them: a lock stops a person choosing a model, not the app using it.
 */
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

/**
 * What a non-admin gets before choosing anything.
 *
 * The app's selection, except a local chat provider: that runs on the admin's own machine,
 * so everybody else would be pointed at a runtime they do not have.
 */
async function inheritedSelection() {
  const app = await appSelection()
  if (!isLocalProvider(app.defaultProvider)) return app
  return {
    ...app,
    defaultProvider: "openrouter",
    defaultModel: await catalogueDefault(CHAT_TASK),
  }
}

/**
 * The models in force for one person: the app's selection, with their own choices on top.
 *
 * Each pair is taken or left whole, so a choice an admin has since locked falls back to the
 * app's provider *and* model rather than to a mixture of the two.
 */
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

/** Refuse a model that is unsupported, or that is locked against this account. */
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

/**
 * Refuses a **move to** the bundled transcriber while an admin has it switched off.
 *
 * Deliberately not a refusal of the value itself. Model Selection sends the whole selection
 * on every save and an admin's row is never reduced to "no choice", so refusing `server`
 * outright would leave anyone who already had it stored unable to save their chat model,
 * their voice or anything else on the page — the switch would lock them out of the form it
 * is set from. Comparing against what is stored narrows it to the one thing worth stopping:
 * choosing a service that cannot run.
 */
async function assertSttServiceOn(sttModel: string, rowId: string): Promise<void> {
  if (!isServerSttModel(sttModel)) return
  if (await sttServiceEnabled()) return
  const stored = await settingsRow(rowId)
  if (stored?.sttModel === sttModel) return
  throw new SettingsError(STT_SERVICE_OFF_REASON, "STT_SERVICE_DISABLED", 409)
}

/**
 * Save model choices: an admin's for the whole app, anyone else's for themselves.
 *
 * A non-admin's pair that matches what they would inherit is stored as *no choice*. That is
 * what lets them save one change while the rest of the form still shows locked models the
 * app picked for them, and it keeps those fields following the admin's later changes.
 */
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

  // `undefined` is left out of the write by Drizzle, so a field the request did not carry
  // keeps its stored value; `null` clears it back to the app's selection. Voices keep an
  // empty choice as null, meaning "let the provider pick".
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

/**
 * One person's own answer to "how is my speech converted", as the menu beside the mic sets it.
 *
 * **Personal, unlike an admin's save in `/app/settings`**, which writes the app-wide row for
 * everybody. This writes the caller's own row, so it is a preference rather than a policy:
 * anyone may transcribe their own dictation with any model their account is allowed, and an
 * admin's pick here does not move anybody else.
 *
 * It read back for admins alone until the menu was opened to everyone; a non-admin's row is
 * returned by `getUserSettings` whenever `usableStt` still allows the model, so a choice
 * made here survives exactly as long as the account is permitted to make it.
 *
 * Upserted rather than updated because somebody who has never chosen has no row of their
 * own, and `defaultModel` is NOT NULL.
 */
export async function setPersonalSttChoice(
  userId: string,
  input: { provider: string; model: string },
) {
  // The caller's real role, read from the database as `updateUserSettings` does rather than
  // taken from `req.user.role` — which is typed nullable and is the request's account of
  // itself. It replaces a hardcoded "admin" that was correct only while this route was
  // admin-only; with the menu open to everyone that constant would have let any account
  // pick a cloud model an admin had locked against it, which is the one thing the locks are
  // for. `usableStt` answers the browser and the bundled model before the catalogue, so
  // neither needs a row or a key to stay choosable.
  const role = await userRole(userId)
  if (input.provider === "openrouter" && !(await usableStt(input.model, role))) {
    throw new SettingsError("Choose a supported transcription model", "UNSUPPORTED_STT_MODEL")
  }
  // The gear beside the microphone sends one field, so an unchanged value never reaches
  // here — but the same helper is used, so the two surfaces answer a switched-off service
  // with one sentence rather than two.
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

/**
 * How *this* person's speech is converted: their own choice if they have one, else the app's.
 *
 * The single resolver for the gear's read and for the transcription itself, so the row the
 * menu ticks is always the row that does the work. An admin's own row is read here and not
 * in `getUserSettings`, because for an admin that function answers with the app's selection.
 *
 * **It returns the choice as stored, never a fallback, and that is load-bearing.** It once
 * resolved a saved `orukeet` to the browser while the service was switched off, so that
 * switching off moved everyone to their own browser. That was wrong, and measurably:
 * `setPersonalSttChoice` writes back whatever the gear is showing, so the resolved value was
 * persisted over the real one and `orukeet` was erased from every row — nothing came back
 * when the service was switched on again, because there was nothing left to come back to.
 * A read-time fallback stops being read-time the moment a writer round-trips it.
 *
 * The fallback belongs at the point of use instead: `use-speech-dictation.ts` reads
 * `serverEnabled` and uses the browser, while the stored row goes on saying what the person
 * actually chose.
 */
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
 * The chat model this person chose, before `getUserSettings` substitutes a usable one.
 *
 * `getUserSettings` silently replaces a choice that is no longer offered — withdrawn from
 * the catalogue, opted out of chat, or locked against this account. The chatbot compares
 * the two so it can say which model is actually answering. Null when they follow the app's
 * selection: nothing they chose was replaced.
 */
export async function savedChatModel(userId: string, role: string): Promise<string | null> {
  const row = await settingsRow(settingsRowFor(role, userId))
  return row?.defaultModel || null
}
