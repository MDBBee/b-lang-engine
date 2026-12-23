/**
 * Verify a catalogue model's capabilities in two stages.
 *
 *  1. Declare — one free, unauthenticated GET to OpenRouter's model list, reading
 *     `supported_parameters` and pricing. This is the provider's *claim*.
 *  2. Probe — a real minimal call per capability that *proves* the claim. Each probe
 *     is one attempt with a tiny token budget; the admin triggers it explicitly.
 *
 * A probe that is throttled (429) or hits a server error (5xx) returns "inconclusive",
 * never "fail": a transient blip must not blacklist a capable model. Everything else
 * that does not produce the expected output — including OpenRouter's definitive
 * "404 no endpoints support these parameters" — is a real "fail".
 */
import OpenAI from "openai"
import { eq, isNull, or } from "drizzle-orm"
import { db } from "../database/index.js"
import { llmModels } from "../database/schema.js"
import { createLLMClient } from "./client.js"
import {
  apiKeyFor,
  forgetModelCatalogue,
  type LlmApplication,
  type LlmModel,
  type ProbeVerdict,
} from "./catalogue.js"

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"
const OPENROUTER_TTS_MODELS_URL = "https://openrouter.ai/api/v1/models?output_modality=speech"
const OPENROUTER_TTS_DEDICATED_URL = "https://openrouter.ai/api/v1/audio/speech/models"
/**
 * The only listing that names transcription models.
 *
 * Measured 2026-12-23: the main `/models` list holds 488 entries and **none** of them is a
 * transcription model, under any `input_modality` or `output_modality` filter, while this
 * one holds 40. So an `audio-stt` row declared against the main list is refused as
 * `MODEL_NOT_LISTED`, which is what kept the category out of the admin panel.
 */
const OPENROUTER_STT_MODELS_URL = "https://openrouter.ai/api/v1/audio/transcriptions/models"

type Modality = string | { type?: string }

type OpenRouterModel = {
  id: string
  name?: string
  context_length?: number
  pricing?: { prompt?: string; completion?: string }
  architecture?: { input_modalities?: Modality[] }
  input_modalities?: Modality[]
  supported_parameters?: string[]
  /** Present on 371 of 475 entries; see declaredFrom for which field is read and why. */
  reasoning?: { default_enabled?: boolean; default_effort?: string; mandatory?: boolean }
  output_modalities?: Array<{
    type?: string
    supported_parameters?: Record<string, unknown> | string[]
  }>
}

export type DeclaredCapabilities = {
  /** Display name and vendor, from OpenRouter's "Vendor: Name" title. */
  label: string
  vendor: string
  declaredToolCalling: boolean
  declaredStructuredOutputs: boolean
  declaredVision: boolean
  declaredReasoning: boolean
  pricingIn: string | null
  pricingOut: string | null
  contextWindow: number | null
  /** Voices and formats declared by the dedicated TTS endpoint (audio-tts only). */
  declaredTtsParams: { voices: string[]; formats: string[] } | null
}

export type ProbeResult = {
  probedToolCalling: ProbeVerdict
  probedStructuredOutputs: ProbeVerdict
  probedVision: ProbeVerdict
  probedStreaming: ProbeVerdict
  probedTts: ProbeVerdict
  notes: Record<string, string>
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

/**
 * Classify a probe error as a real "fail" or an unproven "inconclusive".
 *
 * Only OpenRouter's definitive "no endpoints can handle these parameters" (a 404) is
 * a clean capability refusal → fail. A 429, a 5xx, a provider-side 422 "Provider
 * returned error" (400 or 422), a timeout, or a network error are all transient or
 * provider-specific: the capability is unproven, not disproven, so returning "fail"
 * would wrongly blacklist a model that works elsewhere. These are "inconclusive".
 */
function verdictForError(error: unknown): ProbeVerdict {
  const status = (error as { status?: number } | null)?.status
  const message = error instanceof Error ? error.message : String(error)

  if (status === 404 || /no endpoints|no allowed providers/i.test(message)) return "fail"
  // OpenRouter's wrapper for an upstream rejection, seen as both 400 and 422. It is one
  // provider refusing this request (possibly our tiny probe input), not a statement
  // that the model lacks the capability.
  if (/provider returned error/i.test(message)) return "inconclusive"
  if (status === undefined) return "inconclusive" // network failure, no HTTP status
  if (status === 408 || status === 409 || status === 422 || status === 429) return "inconclusive"
  if (status >= 500 && status < 600) return "inconclusive"
  return "fail"
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One unauthenticated GET returning every model OpenRouter lists for the given application. */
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
    } catch {
      // try the next endpoint
    }
  }
  throw new VerifyError("OpenRouter model list answered no data.", "DECLARE_FAILED", 502)
}

/**
 * The dedicated speech listing — the only one that declares voices.
 *
 * The two listings carry different things and neither is a superset. Measured:
 * `?output_modality=speech` has 43 entries including the `:free` routing variants but
 * **0** declaring voices, while `/audio/speech/models` has 39 entries, no `:` suffixes,
 * and **34** declaring voices. So labels and pricing come from the first and voices from
 * this one, matched by base id.
 */
async function fetchDedicatedSpeechModels(): Promise<OpenRouterModel[]> {
  const response = await fetch(OPENROUTER_TTS_DEDICATED_URL)
  if (!response.ok)
    throw new VerifyError("OpenRouter speech model list is unavailable.", "DECLARE_FAILED", 502)
  const payload = (await response.json()) as { data?: OpenRouterModel[] }
  return payload.data ?? []
}

/** Stage 1: read the provider's declared capabilities from OpenRouter's public list. */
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

/**
 * The ids to try when looking a catalogue model up on the speech endpoint, narrowest
 * first.
 *
 * Catalogue ids name a routing variant; the speech endpoint names the base model and
 * **no id on it carries a `:` suffix**, so matching on the full id never found anything
 * and every model declared no voices at all. Two layers have to come off, and they are
 * different things:
 *
 * - `:free` — the routing suffix. `heygen/heygen-voice-1-turbo:free` needs only this.
 * - a trailing `-free` in the slug itself. `fish-audio/s2.1-pro-free:free` is listed as
 *   `fish-audio/s2.1-pro`, so without this Fish still declared nothing.
 *
 * Tried in order, so a model genuinely named `…-free` matches itself before the
 * shortened form is considered.
 */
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

/**
 * The voices and formats a speech model declares.
 *
 * Read from the dedicated list endpoint. The per-model URL
 * (`/audio/speech/models/<id>`) is **not** used: it answers 404 even for a model that
 * demonstrably works, which is what made this look unavailable.
 *
 * `voices` is empty for a model whose `voice` parameter is typed `unknown` rather than an
 * enum — Fish Audio takes a reference id from the caller's own voice library instead of a
 * fixed set, so an empty list here means "ask the provider", not "no voices".
 */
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

/** Read one OpenRouter list entry into the columns the catalogue stores. */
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
  // The dedicated TTS endpoint nests supported_parameters under output_modalities;
  // the filtered catalog exposes them at the top level.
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
  // OpenRouter titles read "OpenAI: GPT-4o-mini"; fall back to the id prefix.
  const [titleVendor, ...titleRest] = (model.name ?? "").split(": ")
  const hasVendor = titleRest.length > 0
  return {
    label: hasVendor ? titleRest.join(": ") : model.name || value,
    vendor: hasVendor ? titleVendor : value.split("/")[0],
    declaredToolCalling: params.includes("tools"),
    declaredStructuredOutputs: params.includes("structured_outputs"),
    declaredVision: inputModalities.includes("image"),
    // Does this model think when nothing asks it to? That is the question worth answering,
    // because no caller here sends a `reasoning` parameter, so the default is what gets
    // billed.
    //
    // `reasoning.default_enabled` is the provider's own answer and is preferred over
    // `supported_parameters`, which only says the model *accepts* the parameter. Measured
    // on 2026-12-09: google/gemma-4-26b-a4b-it accepts `reasoning` and reports
    // `default_enabled: false`, so the parameter alone marks a model as thinking that does
    // not. An effort of "none" is the same statement by the other field.
    //
    // The fallback matters too: nvidia/nemotron-3.5-super-vl reports `{mandatory: false}`
    // with no `default_enabled`, and openrouter/free (a router) has no reasoning object at
    // all, so for those the accepted parameter is the only signal there is.
    declaredReasoning:
      model.reasoning?.default_effort === "none"
        ? false
        : (model.reasoning?.default_enabled ?? params.includes("reasoning")),
    pricingIn: model.pricing?.prompt ?? null,
    pricingOut: model.pricing?.completion ?? null,
    contextWindow: model.context_length ?? null,
    declaredTtsParams: null,
  }
}

/** Stage 2: prove each capability with one real call. TTS models skip chat probes. */
async function probeTts(
  value: string,
  declared: DeclaredCapabilities | null,
  notes: Record<string, string>,
): Promise<ProbeVerdict> {
  const params = declared?.declaredTtsParams
  const voices = params?.voices ?? []
  const formats = params?.formats ?? []
  // The same preference the synthesiser uses, so a passing probe proves the call the app
  // will actually make: mp3 where offered, otherwise pcm, which is wrapped as WAV.
  const voice = voices[0]
  const format = formats.includes("mp3")
    ? "mp3"
    : formats.includes("pcm")
      ? "pcm"
      : (formats[0] ?? "mp3")

  const apiKey = await apiKeyFor(value)
  try {
    const response = await fetch("https://openrouter.ai/api/v1/audio/speech", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: value,
        input: "hello",
        ...(voice ? { voice } : {}),
        response_format: format,
      }),
    })
    if (!response.ok) {
      const text = await response.text().catch(() => "")
      throw new Error(`OpenRouter TTS ${response.status}: ${text.slice(0, 200)}`)
    }
    const buffer = await response.arrayBuffer()
    if (!buffer.byteLength) {
      notes.tts = "Empty audio response."
      return "fail"
    }
    return "pass"
  } catch (error) {
    notes.tts = messageOf(error)
    return verdictForError(error)
  }
}

export async function probeModel(
  value: string,
  application: LlmApplication = "text-vision",
  declared?: DeclaredCapabilities,
): Promise<ProbeResult> {
  const notes: Record<string, string> = {}
  // A transcription model is never probed. Every probe here is a chat call, which such a
  // model fails by being one — and a "fail" on a model that transcribes perfectly well is
  // worse than no verdict, because it reads as a broken model rather than an untested one.
  if (application === "audio-stt") {
    notes.transcription = "Transcription models are not probed; test one by dictating."
    return {
      probedToolCalling: "inconclusive",
      probedStructuredOutputs: "inconclusive",
      probedVision: "inconclusive",
      probedStreaming: "inconclusive",
      probedTts: "inconclusive",
      notes,
    }
  }
  if (application === "audio-tts") {
    const ttsVerdict = await probeTts(value, declared ?? null, notes)
    return {
      probedToolCalling: "inconclusive",
      probedStructuredOutputs: "inconclusive",
      probedVision: "inconclusive",
      probedStreaming: "inconclusive",
      probedTts: ttsVerdict,
      notes,
    }
  }
  const client = createLLMClient(await apiKeyFor(value))

  const probedToolCalling = await probeTools(client, value, notes)
  const probedStructuredOutputs = await probeStructuredOutputs(client, value, notes)
  const probedVision = await probeVision(client, value, notes)
  const probedStreaming = await probeStreaming(client, value, notes)

  return {
    probedToolCalling,
    probedStructuredOutputs,
    probedVision,
    probedStreaming,
    probedTts: "inconclusive",
    notes,
  }
}

async function probeTools(
  client: OpenAI,
  model: string,
  notes: Record<string, string>,
): Promise<ProbeVerdict> {
  try {
    const response = await client.chat.completions.create({
      model,
      max_tokens: 64,
      tool_choice: "required",
      tools: [
        {
          type: "function",
          function: {
            name: "report_color",
            description: "Report a single color by name.",
            parameters: {
              type: "object",
              properties: { color: { type: "string" } },
              required: ["color"],
              additionalProperties: false,
            },
          },
        },
      ],
      messages: [{ role: "user", content: "Use report_color to report the color red." }],
    })
    const call = response.choices[0]?.message?.tool_calls?.[0]
    if (call?.type !== "function") {
      notes.toolCalling = "No tool call returned."
      return "fail"
    }
    JSON.parse(call.function.arguments) // a malformed args string is a fail, not a crash
    return "pass"
  } catch (error) {
    notes.toolCalling = messageOf(error)
    return verdictForError(error)
  }
}

async function probeStructuredOutputs(
  client: OpenAI,
  model: string,
  notes: Record<string, string>,
): Promise<ProbeVerdict> {
  try {
    // Matches real generation: json_schema + OpenRouter's require_parameters, so a
    // provider that silently drops response_format is caught here, not in production.
    const body = {
      model,
      max_tokens: 64,
      messages: [{ role: "user", content: "Return JSON with a single field color set to red." }],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "color_probe",
          strict: true,
          schema: {
            type: "object",
            properties: { color: { type: "string" } },
            required: ["color"],
            additionalProperties: false,
          },
        },
      },
      provider: { require_parameters: true },
    } as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming

    const response = await client.chat.completions.create(body)
    const content = response.choices[0]?.message?.content
    if (!content) {
      notes.structuredOutputs = "Empty response."
      return "fail"
    }
    const parsed = JSON.parse(content) as { color?: unknown }
    if (typeof parsed.color !== "string") {
      notes.structuredOutputs = "JSON did not match the schema."
      return "fail"
    }
    return "pass"
  } catch (error) {
    notes.structuredOutputs = messageOf(error)
    return verdictForError(error)
  }
}

async function probeVision(
  client: OpenAI,
  model: string,
  notes: Record<string, string>,
): Promise<ProbeVerdict> {
  // A 2x2 solid red PNG. We verify the model *accepts* image input and answers; we
  // cannot reliably verify what it saw across every model, so this is a weaker proof.
  const redPng =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEElEQVR42mNk+M9QzwAEjAwAEWkCUvnt7qAAAAAASUVORK5CYII="
  try {
    const response = await client.chat.completions.create({
      model,
      max_tokens: 16,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Reply with one word for the dominant color." },
            { type: "image_url", image_url: { url: redPng } },
          ],
        },
      ],
    })
    const content = response.choices[0]?.message?.content
    if (!content || !content.trim()) {
      notes.vision = "Empty response to an image."
      return "fail"
    }
    return "pass"
  } catch (error) {
    notes.vision = messageOf(error)
    return verdictForError(error)
  }
}

async function probeStreaming(
  client: OpenAI,
  model: string,
  notes: Record<string, string>,
): Promise<ProbeVerdict> {
  try {
    const stream = await client.chat.completions.create({
      model,
      max_tokens: 16,
      stream: true,
      messages: [{ role: "user", content: "Count: one two three." }],
    })
    let chunks = 0
    for await (const _chunk of stream) {
      chunks += 1
      if (chunks > 1) break
    }
    if (chunks < 1) {
      notes.streaming = "No chunks received."
      return "fail"
    }
    return "pass"
  } catch (error) {
    notes.streaming = messageOf(error)
    return verdictForError(error)
  }
}

/**
 * Declare then probe one model and persist every column, stamping `declaredAt` and
 * `probedAt`. Returns the updated row. `probeNotes` keeps the reason for any
 * fail/inconclusive so an admin can see why.
 */
export async function verifyModel(value: string): Promise<LlmModel> {
  const [existing] = await db.select().from(llmModels).where(eq(llmModels.value, value)).limit(1)
  if (!existing) throw new VerifyError("Model not found.", "NOT_FOUND", 404)

  const application = (existing.application ?? "text-vision") as LlmApplication
  const declared = await declareModel(value, application)
  const probe = await probeModel(value, application, declared)
  const now = new Date()

  const [updated] = await db
    .update(llmModels)
    .set({
      declaredToolCalling: declared.declaredToolCalling,
      declaredStructuredOutputs: declared.declaredStructuredOutputs,
      declaredVision: declared.declaredVision,
      declaredReasoning: declared.declaredReasoning,
      declaredTtsParams: declared.declaredTtsParams,
      pricingIn: declared.pricingIn,
      pricingOut: declared.pricingOut,
      contextWindow: declared.contextWindow ?? existing.contextWindow,
      declaredAt: now,
      probedToolCalling: probe.probedToolCalling,
      probedStructuredOutputs: probe.probedStructuredOutputs,
      probedVision: probe.probedVision,
      probedStreaming: probe.probedStreaming,
      probedTts: probe.probedTts,
      probeNotes: probe.notes,
      probedAt: now,
      updatedAt: now,
    })
    .where(eq(llmModels.value, value))
    .returning()

  forgetModelCatalogue()
  return updated
}

/**
 * Fill in the provider's declared capabilities for models that have never been
 * declared, so the catalogue reflects what the provider says without an admin having
 * to press Verify on each row.
 *
 * `declaredAt IS NULL` is the marker for "never declared". The seven seeded models
 * were inserted by migration 0011 rather than through `createModel`, so they never ran
 * stage 1 and sat at the column defaults — `declaredToolCalling` false — which read as
 * "this model cannot use tools" rather than "nobody has asked yet".
 *
 * Only stage 1 runs here: it is one unauthenticated GET for the whole list, needs no
 * API key and spends nothing. Probing is left to the admin's explicit Verify, because
 * that costs real inference per model.
 *
 * Rows already declared are left alone, so this never overwrites an admin's Verify.
 *
 * **One exception, and it is why `declaredReasoning` is nullable.** A column added after
 * a row was declared would never be filled by the rule above, so every existing model
 * would read as "does not think". A row that is declared but whose `declaredReasoning` is
 * null therefore gets *that column only* — nothing else on it is rewritten, so an admin's
 * Verify still stands. Any future declared column wants the same treatment.
 */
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
    .where(or(isNull(llmModels.declaredAt), isNull(llmModels.declaredReasoning)))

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

    // Already declared, and here only for the null column: fill that and nothing else.
    if (declaredAt) {
      await db
        .update(llmModels)
        .set({ declaredReasoning: capabilities.declaredReasoning, updatedAt: now })
        .where(eq(llmModels.value, value))
      // Cleared per row rather than once after the loop: a throw partway through leaves
      // the earlier writes landed, and a missed clear would hide them for the full hour.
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
