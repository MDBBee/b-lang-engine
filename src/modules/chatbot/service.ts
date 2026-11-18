import { and, eq, inArray } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { lectures, lectureFiles } from "../../core/database/schema.js"
import { createLLMClient, LLMError } from "../../core/llm/client.js"
import {
  getModelList,
  isRateLimitError,
} from "../../core/llm/models.js"
import { buildChatbotSystemPrompt, type ChatbotContext } from "../../core/llm/prompts.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import type { Response } from "express"
import type { SendMessageInput } from "./validation.js"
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

  if (input.skipContext) return undefined

  if (input.question) {
    context.question = input.question
  }

  if (input.vocabulary && input.vocabulary.length > 0) {
    context.vocabulary = input.vocabulary
  }

  const hasContext = context.lectureName || context.question || context.vocabulary
  return hasContext ? context : undefined
}

export async function streamChatMessage(
  userId: string,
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

  const context = await buildContext(input, userId)
  const systemPrompt = buildChatbotSystemPrompt(context)

  const availableModels = getModelList("chatbot")
  const settings = await getUserSettings(userId)
  const preferredModel = availableModels.includes(settings.defaultModel as (typeof availableModels)[number])
    ? settings.defaultModel as (typeof availableModels)[number]
    : availableModels[0]
  const models = [preferredModel, ...availableModels.filter((model) => model !== preferredModel)]
  const client = createLLMClient()

  res.setHeader("Content-Type", "text/event-stream")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")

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

    try {
      res.write(
        `event: model_info\ndata: ${JSON.stringify({ model })}\n\n`
      )

      const messages = [
        { role: "system" as const, content: systemPrompt },
        ...messageHistory.map((m) => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        })),
        { role: "user" as const, content: input.content },
      ]

      const stream = await client.chat.completions.create({
        model,
        messages,
        stream: true,
        max_tokens: 4000,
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

        const content = chunk.choices[0]?.delta?.content
        if (content) {
          accumulatedContent += content
          res.write(
            `event: token\ndata: ${JSON.stringify({ content })}\n\n`
          )
        }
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

      if (!accumulatedContent) {
        throw new LLMError("No content generated", "CHATBOT_EMPTY_RESPONSE")
      }

      res.removeListener("close", onClose)
      res.write(
        `event: session_info\ndata: ${JSON.stringify({
          provider: "OpenRouter",
          model,
          actualModel,
          inputTokens: usage?.inputTokens ?? null,
          outputTokens: usage?.outputTokens ?? null,
          lastTotalTokens: usage?.totalTokens ?? null,
        })}\n\n`
      )
      res.write(
        `event: done\ndata: ${JSON.stringify({ success: true })}\n\n`
      )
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
    messages: [
      { role: "system" as const, content: buildChatbotSystemPrompt(context) },
      ...history.map((message) => ({
        role: message.role,
        content: message.content,
      })),
      { role: "user" as const, content: input.content },
    ],
  }
}

function isTransientError(error: unknown): boolean {
  if (error && typeof error === "object") {
    const status = (error as { status?: number }).status
    if (status && status >= 500) return true
  }
  return false
}
