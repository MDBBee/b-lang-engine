import { eq, isNull, or } from "drizzle-orm"
import { db } from "../database/index.js"
import { llmModels } from "../database/schema.js"
import { forgetModelCatalogue, type LlmApplication } from "./catalogue.js"

async function fetchDedicatedSpeechModels(): Promise<OpenRouterModel[]> {
  const response = await fetch(OPENROUTER_TTS_DEDICATED_URL)
  if (!response.ok)
    throw new VerifyError("OpenRouter speech model list is unavailable.", "DECLARE_FAILED", 502)
  const payload = (await response.json()) as { data?: OpenRouterModel[] }
  return payload.data ?? []
}

export async function declareModel(
  value: string,
  application: LlmApplication = "text-vision",
): Promise<DeclaredCapabilities> {
  const model = (await fetchOpenRouterModels(application)).find(
    (candidate) => candidate.id === value,
  )
  if (!model) {
    throw new VerifyError(`${value} is not in OpenRouter's model list.`, "MODEL_NOT_LISTED", 404)
  }
  const declared = declaredFrom(model, value, application)
  if (application === "audio-tts") {
    try {
      declared.declaredTtsParams = await declaredSpeechParams(value)
    } catch {
      declared.declaredTtsParams = null
    }
  }
  return declared
}

function lookupIds(value: string): string[] {
  const base = value.split(":")[0]
  const withoutFree = base.replace(/-free$/, "")
  return base === withoutFree ? [value, base] : [value, base, withoutFree]
}

function enumValues(params: Record<string, unknown> | undefined, name: string): string[] {
  const param = params?.[name]
  if (!param || typeof param !== "object" || Array.isArray(param)) return []
  const values = (param as { values?: unknown }).values
  return Array.isArray(values) ? values.filter((v): v is string => typeof v === "string") : []
}

async function declaredSpeechParams(
  value: string,
): Promise<DeclaredCapabilities["declaredTtsParams"]> {
  const models = await fetchDedicatedSpeechModels()
  let entry: OpenRouterModel | undefined
  for (const id of lookupIds(value)) {
    entry = models.find((candidate) => candidate.id === id)
    if (entry) break
  }
  if (!entry) return { voices: [], formats: [] }

  const params = (entry.output_modalities ?? []).find(
    (m) => m?.type === "speech",
  )?.supported_parameters
  const record =
    params && typeof params === "object" && !Array.isArray(params)
      ? (params as Record<string, unknown>)
      : undefined

  return { voices: enumValues(record, "voice"), formats: enumValues(record, "response_format") }
}

function modalityTypes(modalities: Modality[] | undefined): string[] {
  return (modalities ?? [])
    .map((entry) => (typeof entry === "string" ? entry : (entry?.type ?? "")))
    .filter(Boolean)
}

function declaredFrom(
  model: OpenRouterModel,
  value: string,
  application: LlmApplication = "text-vision",
): DeclaredCapabilities {
  const topLevelParams = model.supported_parameters ?? []
  const nestedParams = (model.output_modalities ?? []).flatMap((entry) =>
    entry?.supported_parameters &&
    typeof entry.supported_parameters === "object" &&
    !Array.isArray(entry.supported_parameters)
      ? Object.keys(entry.supported_parameters)
      : Array.isArray(entry?.supported_parameters)
        ? (entry.supported_parameters as string[])
        : [],
  )
  const params = topLevelParams.length ? topLevelParams : nestedParams

  const inputModalities = modalityTypes(
    model.architecture?.input_modalities ?? model.input_modalities,
  )
  const [titleVendor, ...titleRest] = (model.name ?? "").split(": ")
  const hasVendor = titleRest.length > 0
  return {
    label: hasVendor ? titleRest.join(": ") : model.name || value,
    vendor: hasVendor ? titleVendor : value.split("/")[0],
    declaredToolCalling: params.includes("tools"),
    declaredStructuredOutputs: params.includes("structured_outputs"),
    declaredVision: inputModalities.includes("image"),
    declaredReasoning:
      model.reasoning?.default_effort === "none"
        ? false
        : (model.reasoning?.default_enabled ?? params.includes("reasoning")),
    declaredTemperature: params.includes("temperature"),
    pricingIn: model.pricing?.prompt ?? null,
    pricingOut: model.pricing?.completion ?? null,
    contextWindow: model.context_length ?? null,
    declaredTtsParams: null,
  }
}

export async function declareUndeclaredModels(): Promise<{
  declared: string[]
  missing: string[]
  filledReasoning: string[]
}> {
  const rows = await db
    .select({
      value: llmModels.value,
      application: llmModels.application,
      declaredAt: llmModels.declaredAt,
    })
    .from(llmModels)
    .where(
      or(
        isNull(llmModels.declaredAt),
        isNull(llmModels.declaredReasoning),
        isNull(llmModels.declaredTemperature),
      ),
    )

  if (rows.length === 0) return { declared: [], missing: [], filledReasoning: [] }

  const chatListed = await fetchOpenRouterModels("text-vision")
  const ttsListed = await fetchOpenRouterModels("audio-tts")
  const byId = new Map([...chatListed, ...ttsListed].map((model) => [model.id, model]))
  const now = new Date()
  const declared: string[] = []
  const missing: string[] = []
  const filledReasoning: string[] = []

  for (const { value, application, declaredAt } of rows) {
    const app = (application ?? "text-vision") as LlmApplication
    const entry = byId.get(value)
    if (!entry) {
      missing.push(value)
      continue
    }
    const capabilities = declaredFrom(entry, value, app)

    if (declaredAt) {
      await db
        .update(llmModels)
        .set({
          declaredReasoning: capabilities.declaredReasoning,
          declaredTemperature: capabilities.declaredTemperature,
          updatedAt: now,
        })
        .where(eq(llmModels.value, value))
      forgetModelCatalogue()
      filledReasoning.push(value)
      continue
    }
    if (app === "audio-tts") {
      try {
        const single = await fetch(`https://openrouter.ai/api/v1/audio/speech/models/${value}`)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)
        const speechModality = (
          single as { data?: OpenRouterModel } | null
        )?.data?.output_modalities?.find((m) => m?.type === "speech")
        const params = speechModality?.supported_parameters
        const voices =
          params &&
          typeof params === "object" &&
          !Array.isArray(params) &&
          params.voice &&
          typeof params.voice === "object" &&
          "values" in params.voice
            ? ((params.voice as { values?: string[] }).values ?? [])
            : []
        const formats =
          params &&
          typeof params === "object" &&
          !Array.isArray(params) &&
          params.response_format &&
          typeof params.response_format === "object" &&
          "values" in params.response_format
            ? ((params.response_format as { values?: string[] }).values ?? [])
            : []
        capabilities.declaredTtsParams = { voices, formats }
      } catch {
        capabilities.declaredTtsParams = null
      }
    }
    await db
      .update(llmModels)
      .set({
        label: capabilities.label,
        vendor: capabilities.vendor,
        declaredToolCalling: capabilities.declaredToolCalling,
        declaredStructuredOutputs: capabilities.declaredStructuredOutputs,
        declaredVision: capabilities.declaredVision,
        declaredReasoning: capabilities.declaredReasoning,
        declaredTemperature: capabilities.declaredTemperature,
        declaredTtsParams: capabilities.declaredTtsParams,
        pricingIn: capabilities.pricingIn,
        pricingOut: capabilities.pricingOut,
        contextWindow: capabilities.contextWindow ?? undefined,
        declaredAt: now,
        updatedAt: now,
      })
      .where(eq(llmModels.value, value))
    forgetModelCatalogue()
    declared.push(value)
  }

  return { declared, missing, filledReasoning }
}

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"
const OPENROUTER_TTS_MODELS_URL = "https://openrouter.ai/api/v1/models?output_modality=speech"
export const OPENROUTER_TTS_DEDICATED_URL = "https://openrouter.ai/api/v1/audio/speech/models"
const OPENROUTER_STT_MODELS_URL = "https://openrouter.ai/api/v1/audio/transcriptions/models"

export type Modality = string | { type?: string }

export type OpenRouterModel = {
  id: string
  name?: string
  context_length?: number
  pricing?: { prompt?: string; completion?: string }
  architecture?: { input_modalities?: Modality[] }
  input_modalities?: Modality[]
  supported_parameters?: string[]
  reasoning?: { default_enabled?: boolean; default_effort?: string; mandatory?: boolean }
  output_modalities?: Array<{
    type?: string
    supported_parameters?: Record<string, unknown> | string[]
  }>
}

export type DeclaredCapabilities = {
  label: string
  vendor: string
  declaredToolCalling: boolean
  declaredStructuredOutputs: boolean
  declaredVision: boolean
  declaredReasoning: boolean
  declaredTemperature: boolean
  pricingIn: string | null
  pricingOut: string | null
  contextWindow: number | null
  declaredTtsParams: { voices: string[]; formats: string[] } | null
}

export class VerifyError extends Error {
  constructor(
    message: string,
    public code: string,
    public status = 400,
  ) {
    super(message)
    this.name = "VerifyError"
  }
}

export async function fetchOpenRouterModels(
  application: LlmApplication = "text-vision",
): Promise<OpenRouterModel[]> {
  const urls =
    application === "audio-tts"
      ? [OPENROUTER_TTS_MODELS_URL, OPENROUTER_TTS_DEDICATED_URL]
      : application === "audio-stt"
        ? [OPENROUTER_STT_MODELS_URL]
        : [OPENROUTER_MODELS_URL]
  for (const url of urls) {
    try {
      const response = await fetch(url)
      if (!response.ok) continue
      const payload = (await response.json()) as { data?: OpenRouterModel[] }
      if (payload.data?.length) return payload.data
    } catch {}
  }
  throw new VerifyError("OpenRouter model list answered no data.", "DECLARE_FAILED", 502)
}
