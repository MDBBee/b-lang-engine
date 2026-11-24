import { and, eq, inArray } from "drizzle-orm"
import type OpenAI from "openai"
import { db } from "../../core/database/index.js"
import { lectures, lectureFiles } from "../../core/database/schema.js"
import { createLLMClient, LLMError } from "../../core/llm/client.js"
import { isRateLimitError } from "../../core/llm/models.js"
import { apiKeyFor, getModelList, getToolCallingChatModels } from "../../core/llm/catalogue.js"
import {
  ToolCallAccumulator,
  parseToolArguments,
  toolDeclarations,
} from "../../core/tools/chat-tools.js"
import { findTool, isDestructiveTool, isReadOnlyTool, toolsForRole } from "../../core/tools/registry.js"
import { executeTool } from "../../core/tools/runners.js"
import { buildChatbotSystemPrompt, type ChatbotContext } from "../../core/llm/prompts.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import type { Response } from "express"
import type { ExecuteToolInput, SendMessageInput } from "./validation.js"
import { getUserSettings } from "../settings/service.js"

export class ChatbotError extends Error {
  constructor(
    message: string,
    public code: string
  ) {
    super(message)
    this.name = "ChatbotError"
  }
}

async function buildContext(
  input: SendMessageInput,
  userId: string
): Promise<ChatbotContext | undefined> {
  const context: ChatbotContext = {}

  if (input.lectureId) {
    const [lecture] = await db
      .select()
      .from(lectures)
      .where(and(eq(lectures.id, input.lectureId), eq(lectures.userId, userId)))
      .limit(1)

    if (!lecture) {
      throw new ChatbotError("Lecture not found", "LECTURE_NOT_FOUND")
    }

    if (input.contextFileIds?.length) {
      if (new Set(input.contextFileIds).size !== input.contextFileIds.length) {
        throw new ChatbotError("Duplicate context files are not allowed", "INVALID_CONTEXT_FILES")
      }
    }

    if (!input.skipContext) {
      const files = input.contextFileIds
        ? input.contextFileIds.length === 0
          ? []
          : await db
              .select({ id: lectureFiles.id, extractedText: lectureFiles.extractedText })
              .from(lectureFiles)
              .where(and(
                eq(lectureFiles.lectureId, input.lectureId),
                inArray(lectureFiles.id, input.contextFileIds),
              ))
        : await db
            .select({ id: lectureFiles.id, extractedText: lectureFiles.extractedText })
            .from(lectureFiles)
            .where(eq(lectureFiles.lectureId, input.lectureId))

      if (input.contextFileIds && files.length !== input.contextFileIds.length) {
        throw new ChatbotError("One or more context files do not belong to this lecture", "INVALID_CONTEXT_FILES")
      }

      const extractedText = files
        .map((file) => file.extractedText)
        .filter((text): text is string => text !== null && text.length > 0)
        .join("\n\n")

      if (extractedText) {
        context.lectureName = lecture.name
        context.extractedText = extractedText
      }
    }
  } else if (input.contextFileIds?.length) {
    throw new ChatbotError("Context files require a lecture", "INVALID_CONTEXT_FILES")
  }

  // Attached items are an explicit user choice, so they survive skipContext, which
  // only suppresses the lecture-file context. This path is independent of lectures.
  if (input.contextItems?.length) {
    context.items = input.contextItems
  }

  if (input.skipContext) return context.items ? context : undefined

  if (input.question) {
    context.question = input.question
  }

  if (input.vocabulary && input.vocabulary.length > 0) {
    context.vocabulary = input.vocabulary
  }

  const hasContext = context.lectureName || context.question || context.vocabulary || context.items
  return hasContext ? context : undefined
}

/** How many times in one message the model may call tools before it must answer. */
const MAX_TOOL_ROUNDS = 3

/** How much of a tool result is fed back to the model. */
const TOOL_RESULT_LIMIT = 20000

export type ChatUser = {
  id: string
  role: string
  /** The caller's cookie header, forwarded when the chatbot runs a tool via loopback. */
  cookie: string
}

export async function streamChatMessage(
  user: ChatUser,
  input: SendMessageInput,
  res: Response
): Promise<void> {
  let messageHistory = input.history.slice(-100)
  let estimatedTokens = messageHistory.reduce(
    (sum, m) => sum + m.content.length / 4,
    0
  )

  while (estimatedTokens > 100000 && messageHistory.length > 0) {
    estimatedTokens -= messageHistory[0].content.length / 4
    messageHistory = messageHistory.slice(1)
  }

  const context = await buildContext(input, user.id)

  const availableModels = await getModelList("chatbot")
  const settings = await getUserSettings(user.id)
  const preferredModel = availableModels.includes(settings.defaultModel)
    ? settings.defaultModel
    : availableModels[0]

  // Tools go only to models whose tool-calling probe passed, and only the ones this
  // user's role allows — a non-admin is never offered an admin tool. Mutating tools
  // are declared so the model can *propose* one; they are never run without a Confirm.
  const toolCapable = new Set(await getToolCallingChatModels())
  const offeredTools = toolsForRole(user.role, { includeWrites: true })
  const declarations = toolDeclarations(offeredTools)

  // Fallbacks keep the tools. A model that cannot call them answers questions about the
  // bank with "I have no access", which reads as a missing feature rather than a rate
  // limit, so it is tried only after every tool-capable model has failed. The user's own
  // default still leads the chain, tool-capable or not.
  const fallbacks = availableModels.filter((model) => model !== preferredModel)
  const models =
    declarations.length > 0
      ? [
          preferredModel,
          ...fallbacks.filter((model) => toolCapable.has(model)),
          ...fallbacks.filter((model) => !toolCapable.has(model)),
        ]
      : [preferredModel, ...fallbacks]
  const toolSummary = offeredTools.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
  }))

  res.setHeader("Content-Type", "text/event-stream")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")

  const send = (event: string, payload: unknown) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)

  let lastError: Error | null = null
  let accumulatedContent = ""
  let aborted = false

  const onClose = () => {
    if (!res.writableEnded) aborted = true
  }
  res.on("close", onClose)

  for (const model of models) {
    accumulatedContent = ""
    let actualModel: string = model
    let responseId: string | null = null
    let finishReason: string | null = null
    let usage: { inputTokens: number; outputTokens: number; totalTokens: number } | null = null

    const toolsEnabled = declarations.length > 0 && toolCapable.has(model)
    const systemPrompt = buildChatbotSystemPrompt(
      context,
      toolsEnabled ? toolSummary : undefined,
      input.language,
    )

    try {
      const client = createLLMClient(await apiKeyFor(model))
      send("model_info", { model })
      send("tools_info", {
        enabled: toolsEnabled,
        names: toolsEnabled ? offeredTools.map((tool) => tool.name) : [],
      })

      const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
        { role: "system", content: systemPrompt },
        ...messageHistory.map((m) => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        })),
        { role: "user", content: input.content },
      ]

      let proposed = false
      let rounds = 0

      while (true) {
        const accumulator = new ToolCallAccumulator()
        let roundContent = ""

        const stream = await client.chat.completions.create({
          model,
          messages,
          stream: true,
          max_tokens: 4000,
          ...(toolsEnabled ? { tools: declarations } : {}),
        })

        for await (const chunk of stream) {
          if (aborted) break

          responseId = chunk.id || responseId
          if (chunk.model) actualModel = chunk.model
          finishReason = chunk.choices[0]?.finish_reason ?? finishReason
          if (chunk.usage) {
            usage = {
              inputTokens: chunk.usage.prompt_tokens,
              outputTokens: chunk.usage.completion_tokens,
              totalTokens: chunk.usage.total_tokens,
            }
          }

          const delta = chunk.choices[0]?.delta
          if (delta?.content) {
            roundContent += delta.content
            accumulatedContent += delta.content
            send("token", { content: delta.content })
          }
          accumulator.add(delta?.tool_calls)
        }

        if (aborted) break

        const calls = accumulator.list().filter((call) => call.name)
        if (calls.length === 0) break

        if (rounds >= MAX_TOOL_ROUNDS) {
          send("warning", { message: "Tool limit reached for this message." })
          break
        }
        rounds += 1

        messages.push({
          role: "assistant",
          content: roundContent || null,
          tool_calls: calls.map((call) => ({
            id: call.id,
            type: "function" as const,
            function: { name: call.name, arguments: call.arguments },
          })),
        })

        for (const call of calls) {
          const title = findTool(call.name)?.title ?? call.name

          // A mutating tool is proposed, never run here: the turn ends and nothing
          // happens until the user clicks Confirm, which posts it back to /tools/execute.
          if (!isReadOnlyTool(call.name)) {
            send("tool_proposal", {
              id: call.id,
              name: call.name,
              title,
              destructive: isDestructiveTool(call.name),
              arguments: safeToolArguments(call.arguments),
            })
            proposed = true
            break
          }

          send("tool_call", { id: call.id, name: call.name, title })
          try {
            const result = await executeTool(call.name, parseToolArguments(call), {
              userId: user.id,
              role: user.role,
              cookie: user.cookie,
            })
            send("tool_result", { id: call.id, name: call.name, ok: true })
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify(result ?? null).slice(0, TOOL_RESULT_LIMIT),
            })
          } catch (toolError) {
            const message = toolError instanceof Error ? toolError.message : String(toolError)
            send("tool_result", { id: call.id, name: call.name, ok: false, error: message })
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify({ error: message }),
            })
          }
        }

        if (proposed) break
      }

      logLLMResponse({
        operation: "chatbot.send_message",
        model: actualModel,
        responseId,
        finishReason,
        usage,
        content: accumulatedContent,
        partial: aborted,
      })

      if (aborted) {
        res.removeListener("close", onClose)
        return
      }

      // A turn that ends in a proposal legitimately carries no prose.
      if (!accumulatedContent && !proposed) {
        throw new LLMError("No content generated", "CHATBOT_EMPTY_RESPONSE")
      }

      res.removeListener("close", onClose)
      send("session_info", {
        provider: "OpenRouter",
        model,
        actualModel,
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        lastTotalTokens: usage?.totalTokens ?? null,
      })
      send("done", { success: true })
      res.end()
      return
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      logLLMResponse({
        operation: "chatbot.send_message",
        model: actualModel,
        responseId,
        finishReason,
        usage,
        content: accumulatedContent,
        partial: true,
        error: lastError.message,
      })
      logDevelopmentEvent("llm.request_failed", {
        operation: "chatbot.send_message",
        model,
        error: lastError.message,
      })

      if (isRateLimitError(error)) {
        res.write(
          `event: warning\ndata: ${JSON.stringify({
            message: `Model ${model} rate limited, trying next...`,
          })}\n\n`
        )
        continue
      }

      if (isTransientError(error)) {
        res.write(
          `event: warning\ndata: ${JSON.stringify({
            message: `Model ${model} error, trying next...`,
          })}\n\n`
        )
        continue
      }

      res.removeListener("close", onClose)
      throw error
    }
  }

  res.removeListener("close", onClose)
  const errorCode = isRateLimitError(lastError)
    ? "CHATBOT_RATE_LIMITED"
    : "CHATBOT_STREAM_FAILED"

  res.write(
    `event: error\ndata: ${JSON.stringify({
      code: errorCode,
      message: "All models failed",
    })}\n\n`
  )
  res.end()
}

export async function prepareLocalChat(
  userId: string,
  input: SendMessageInput,
) {
  const settings = await getUserSettings(userId)
  if (settings.defaultProvider !== "ollama") {
    throw new ChatbotError("Ollama is not the selected provider", "PROVIDER_NOT_OLLAMA")
  }

  const context = await buildContext(input, userId)
  const history = input.history.slice(-100)
  let estimatedTokens = history.reduce((sum, message) => sum + message.content.length / 4, 0)
  while (estimatedTokens > 100000 && history.length > 0) {
    estimatedTokens -= history[0].content.length / 4
    history.shift()
  }

  return {
    model: settings.defaultModel,
    // Ollama runs in the browser, so a tool loop would mean the browser executing
    // tools. Out of scope: the local path declares none, and the panel says so.
    toolsEnabled: false,
    messages: [
      {
        role: "system" as const,
        content: buildChatbotSystemPrompt(context, undefined, input.language),
      },
      ...history.map((message) => ({
        role: message.role,
        content: message.content,
      })),
      { role: "user" as const, content: input.content },
    ],
  }
}

/** Best-effort parse for display and confirmation; malformed JSON becomes {}. */
function safeToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = raw.trim() ? JSON.parse(raw) : {}
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * Run a tool the user confirmed in the chat panel.
 *
 * It goes through the same registry executor as every other door, so the admin check,
 * the schema validation and the result shape are identical whether the caller was
 * Claude Code over MCP or the in-app bot. The browser never calls the bank endpoints
 * directly for this — that would put write logic in the browser and give the two doors
 * different paths to the same delete.
 */
export async function runConfirmedTool(user: ChatUser, input: ExecuteToolInput): Promise<unknown> {
  return executeTool(input.name, input.arguments ?? {}, {
    userId: user.id,
    role: user.role,
    cookie: user.cookie,
  })
}

function isTransientError(error: unknown): boolean {
  if (error && typeof error === "object") {
    const status = (error as { status?: number }).status
    if (status && status >= 500) return true
  }
  return false
}
