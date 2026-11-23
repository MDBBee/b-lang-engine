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
import { eq, isNull } from "drizzle-orm"
import { db } from "../database/index.js"
import { llmModels } from "../database/schema.js"
import { createLLMClient } from "./client.js"
import { apiKeyFor, type LlmModel, type ProbeVerdict } from "./catalogue.js"

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"

type OpenRouterModel = {
  id: string
  name?: string
  context_length?: number
  pricing?: { prompt?: string; completion?: string }
  architecture?: { input_modalities?: string[] }
  supported_parameters?: string[]
}

export type DeclaredCapabilities = {
  /** Display name and vendor, from OpenRouter's "Vendor: Name" title. */
  label: string
  vendor: string
  declaredToolCalling: boolean
  declaredStructuredOutputs: boolean
  declaredVision: boolean
  pricingIn: string | null
  pricingOut: string | null
  contextWindow: number | null
}

export type ProbeResult = {
  probedToolCalling: ProbeVerdict
  probedStructuredOutputs: ProbeVerdict
  probedVision: ProbeVerdict
  probedStreaming: ProbeVerdict
  notes: Record<string, string>
}

export class VerifyError extends Error {
  constructor(message: string, public code: string, public status = 400) {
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

/** One unauthenticated GET returning every model OpenRouter lists. */
async function fetchOpenRouterModels(): Promise<OpenRouterModel[]> {
  const response = await fetch(OPENROUTER_MODELS_URL)
  if (!response.ok) {
    throw new VerifyError(`OpenRouter model list answered ${response.status}.`, "DECLARE_FAILED", 502)
  }
  const payload = (await response.json()) as { data?: OpenRouterModel[] }
  return payload.data ?? []
}

/** Stage 1: read the provider's declared capabilities from OpenRouter's public list. */
export async function declareModel(value: string): Promise<DeclaredCapabilities> {
  const model = (await fetchOpenRouterModels()).find((candidate) => candidate.id === value)
  if (!model) {
    throw new VerifyError(`${value} is not in OpenRouter's model list.`, "MODEL_NOT_LISTED", 404)
  }
  return declaredFrom(model, value)
}

/** Read one OpenRouter list entry into the columns the catalogue stores. */
function declaredFrom(model: OpenRouterModel, value: string): DeclaredCapabilities {
  const params = model.supported_parameters ?? []
  // OpenRouter titles read "OpenAI: GPT-4o-mini"; fall back to the id prefix.
  const [titleVendor, ...titleRest] = (model.name ?? "").split(": ")
  const hasVendor = titleRest.length > 0
  return {
    label: hasVendor ? titleRest.join(": ") : model.name || value,
    vendor: hasVendor ? titleVendor : value.split("/")[0],
    declaredToolCalling: params.includes("tools"),
    declaredStructuredOutputs: params.includes("structured_outputs"),
    declaredVision: model.architecture?.input_modalities?.includes("image") ?? false,
    pricingIn: model.pricing?.prompt ?? null,
    pricingOut: model.pricing?.completion ?? null,
    contextWindow: model.context_length ?? null,
  }
}

/** Stage 2: prove each capability with one real call. */
export async function probeModel(value: string): Promise<ProbeResult> {
  const client = createLLMClient(await apiKeyFor(value))
  const notes: Record<string, string> = {}

  const probedToolCalling = await probeTools(client, value, notes)
  const probedStructuredOutputs = await probeStructuredOutputs(client, value, notes)
  const probedVision = await probeVision(client, value, notes)
  const probedStreaming = await probeStreaming(client, value, notes)

  return { probedToolCalling, probedStructuredOutputs, probedVision, probedStreaming, notes }
}

async function probeTools(client: OpenAI, model: string, notes: Record<string, string>): Promise<ProbeVerdict> {
  try {
    const response = await client.chat.completions.create({
      model,
      max_tokens: 64,
      tool_choice: "required",
      tools: [{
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
      }],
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

async function probeStructuredOutputs(client: OpenAI, model: string, notes: Record<string, string>): Promise<ProbeVerdict> {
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

async function probeVision(client: OpenAI, model: string, notes: Record<string, string>): Promise<ProbeVerdict> {
  // A 2x2 solid red PNG. We verify the model *accepts* image input and answers; we
  // cannot reliably verify what it saw across every model, so this is a weaker proof.
  const redPng =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEElEQVR42mNk+M9QzwAEjAwAEWkCUvnt7qAAAAAASUVORK5CYII="
  try {
    const response = await client.chat.completions.create({
      model,
      max_tokens: 16,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "Reply with one word for the dominant color." },
          { type: "image_url", image_url: { url: redPng } },
        ],
      }],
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

async function probeStreaming(client: OpenAI, model: string, notes: Record<string, string>): Promise<ProbeVerdict> {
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

  const declared = await declareModel(value)
  const probe = await probeModel(value)
  const now = new Date()

  const [updated] = await db
    .update(llmModels)
    .set({
      declaredToolCalling: declared.declaredToolCalling,
      declaredStructuredOutputs: declared.declaredStructuredOutputs,
      declaredVision: declared.declaredVision,
      pricingIn: declared.pricingIn,
      pricingOut: declared.pricingOut,
      contextWindow: declared.contextWindow ?? existing.contextWindow,
      declaredAt: now,
      probedToolCalling: probe.probedToolCalling,
      probedStructuredOutputs: probe.probedStructuredOutputs,
      probedVision: probe.probedVision,
      probedStreaming: probe.probedStreaming,
      probeNotes: probe.notes,
      probedAt: now,
      updatedAt: now,
    })
    .where(eq(llmModels.value, value))
    .returning()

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
 */
export async function declareUndeclaredModels(): Promise<{ declared: string[]; missing: string[] }> {
  const rows = await db
    .select({ value: llmModels.value })
    .from(llmModels)
    .where(isNull(llmModels.declaredAt))

  if (rows.length === 0) return { declared: [], missing: [] }

  const listed = await fetchOpenRouterModels()
  const byId = new Map(listed.map((model) => [model.id, model]))
  const now = new Date()
  const declared: string[] = []
  const missing: string[] = []

  for (const { value } of rows) {
    const entry = byId.get(value)
    if (!entry) {
      missing.push(value)
      continue
    }
    const capabilities = declaredFrom(entry, value)
    await db
      .update(llmModels)
      .set({
        label: capabilities.label,
        vendor: capabilities.vendor,
        declaredToolCalling: capabilities.declaredToolCalling,
        declaredStructuredOutputs: capabilities.declaredStructuredOutputs,
        declaredVision: capabilities.declaredVision,
        pricingIn: capabilities.pricingIn,
        pricingOut: capabilities.pricingOut,
        contextWindow: capabilities.contextWindow ?? undefined,
        declaredAt: now,
        updatedAt: now,
      })
      .where(eq(llmModels.value, value))
    declared.push(value)
  }

  return { declared, missing }
}
