import OpenAI from "openai"
import { eq } from "drizzle-orm"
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
import { declareModel, VerifyError } from "./declare.js"
import type { DeclaredCapabilities } from "./declare.js"

export type ProbeResult = {
  probedToolCalling: ProbeVerdict
  probedStructuredOutputs: ProbeVerdict
  probedVision: ProbeVerdict
  probedStreaming: ProbeVerdict
  probedTts: ProbeVerdict
  notes: Record<string, string>
}

function verdictForError(error: unknown): ProbeVerdict {
  const status = (error as { status?: number } | null)?.status
  const message = error instanceof Error ? error.message : String(error)

  if (status === 404 || /no endpoints|no allowed providers/i.test(message)) return "fail"
  if (/provider returned error/i.test(message)) return "inconclusive"
  if (status === undefined) return "inconclusive"
  if (status === 408 || status === 409 || status === 422 || status === 429) return "inconclusive"
  if (status >= 500 && status < 600) return "inconclusive"
  return "fail"
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function probeTts(
  value: string,
  declared: DeclaredCapabilities | null,
  notes: Record<string, string>,
): Promise<ProbeVerdict> {
  const params = declared?.declaredTtsParams
  const voices = params?.voices ?? []
  const formats = params?.formats ?? []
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
    JSON.parse(call.function.arguments)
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
      declaredTemperature: declared.declaredTemperature,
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
