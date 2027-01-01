import { and, eq, inArray, or } from "drizzle-orm"
import type OpenAI from "openai"
import { db } from "../../core/database/index.js"
import { lectures, lectureFiles } from "../../core/database/schema.js"
import { lectureSharedWith } from "../shares/access.js"
import { LLMError } from "../../core/llm/client.js"
import { isLocalProvider, isRateLimitError } from "../../core/llm/models.js"
import { isQuotaError, LLMClientFactory } from "../../core/llm/factory.js"
import {
  apiKeyFor,
  getModelList,
  getModelsForTask,
  getToolCallingChatModels,
  offeredTo,
} from "../../core/llm/catalogue.js"
import {
  ToolCallAccumulator,
  parseToolArguments,
  toolDeclarations,
} from "../../core/tools/chat-tools.js"
import {
  findTool,
  isDestructiveTool,
  isReadOnlyTool,
  toolsForRole,
} from "../../core/tools/registry.js"
import { executeTool } from "../../core/tools/runners.js"
import { buildChatbotSystemPrompt, type ChatbotContext } from "../../core/llm/chatbot-prompts.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import type { Response } from "express"
import { keepAlive } from "../../core/http/keep-alive.js"
import type { ExecuteToolInput, SendMessageInput } from "./validation.js"
import { spendAllowance } from "../limits/service.js"
import { getUserSettings, savedChatModel, thinkingFor } from "../settings/service.js"

export class ChatbotError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400,
  ) {
    super(message)
    this.name = "ChatbotError"
  }
}

async function buildContext(
  input: SendMessageInput,
  userId: string,
): Promise<ChatbotContext | undefined> {
  const context: ChatbotContext = {}

  if (input.lectureId) {
    const [lecture] = await db
      .select()
      .from(lectures)
      .where(
        and(
          eq(lectures.id, input.lectureId),
          or(
            eq(lectures.userId, userId),
            eq(lectures.isDefault, true),
            lectureSharedWith(userId, lectures.id),
          ),
        ),
      )
      .limit(1)

    if (!lecture) {
      throw new ChatbotError("Lecture not found", "LECTURE_NOT_FOUND", 404)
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
              .where(
                and(
                  eq(lectureFiles.lectureId, input.lectureId),
                  inArray(lectureFiles.id, input.contextFileIds),
                ),
              )
        : await db
            .select({ id: lectureFiles.id, extractedText: lectureFiles.extractedText })
            .from(lectureFiles)
            .where(eq(lectureFiles.lectureId, input.lectureId))

      if (input.contextFileIds && files.length !== input.contextFileIds.length) {
        throw new ChatbotError(
          "One or more context files do not belong to this lecture",
          "INVALID_CONTEXT_FILES",
        )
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

const MAX_TOOL_ROUNDS = 3

const TOOL_RESULT_LIMIT = 20000

export type ChatUser = {
  id: string
  role: string
  cookie: string
}

export async function streamChatMessage(
  user: ChatUser,
  input: SendMessageInput,
  res: Response,
): Promise<void> {
  let messageHistory = input.history.slice(-100)
  let estimatedTokens = messageHistory.reduce((sum, m) => sum + m.content.length / 4, 0)

  while (estimatedTokens > 100000 && messageHistory.length > 0) {
    estimatedTokens -= messageHistory[0].content.length / 4
    messageHistory = messageHistory.slice(1)
  }

  const context = await buildContext(input, user.id)

  const availableModels = await getModelList("chatbot")
  const settings = await getUserSettings(user.id)
  const unlocked = (await getModelsForTask("chatbot")).find((entry) =>
    offeredTo(entry, user.role),
  )?.value
  const model = availableModels.includes(settings.defaultModel) ? settings.defaultModel : unlocked

  if (!model) {
    throw new ChatbotError(
      "No chat model is available on your account. Ask an admin to unlock one.",
      "NO_MODEL_AVAILABLE",
      409,
    )
  }

  const requested = await savedChatModel(user.id, user.role)
  const switched = requested !== null && requested !== model ? requested : null

  const toolCapable = new Set(await getToolCallingChatModels())
  const offeredTools = toolsForRole(user.role, { includeWrites: true })
  const declarations = toolDeclarations(offeredTools)

  const toolSummary = offeredTools.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
  }))

  await spendAllowance(user.id, "chat")

  res.setHeader("Content-Type", "text/event-stream")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")
  keepAlive(res)

  const send = (event: string, payload: unknown) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)

  let accumulatedContent = ""
  let aborted = false

  const onClose = () => {
    if (!res.writableEnded) aborted = true
  }
  res.on("close", onClose)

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
    const factory = LLMClientFactory.getInstance()
    const client = factory.getClient(await apiKeyFor(model))
    send("model_info", { model })
    send("tools_info", {
      enabled: toolsEnabled,
      names: toolsEnabled ? offeredTools.map((tool) => tool.name) : [],
    })
    const notices = [
      switched
        ? `${switched} is no longer available, so ${model} answered instead.` +
          " Pick another model in Settings."
        : null,
      declarations.length > 0 && !toolsEnabled
        ? `${model} cannot call tools, so the question bank and your own data are ` +
          `out of reach in this chat. Switch to a tool-capable model in Settings.`
        : null,
    ].filter((line): line is string => line !== null)
    if (notices.length > 0) send("warning", { message: notices.join(" ") })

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

    const effort = await thinkingFor(user.id, "chat")

    while (true) {
      const accumulator = new ToolCallAccumulator()
      let roundContent = ""

      const stream = await factory.executeWithRetry(
        () =>
          client.chat.completions.create({
            model,
            messages,
            stream: true,
            max_tokens: 4000,
            reasoning_effort: effort,
            ...(toolsEnabled ? { tools: declarations } : {}),
          }),
        { operation: "chatbot.send_message", model },
      )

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
          const serialized = JSON.stringify(result ?? null)
          const oversized = serialized.length > TOOL_RESULT_LIMIT
          send("tool_result", {
            id: call.id,
            name: call.name,
            ok: !oversized,
            ...(oversized
              ? { error: `Result too large to read (${serialized.length} characters).` }
              : {}),
          })
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: oversized ? oversizedNotice(call.name, serialized.length) : serialized,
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
    const failure = error instanceof Error ? error : new Error(String(error))
    logLLMResponse({
      operation: "chatbot.send_message",
      model: actualModel,
      responseId,
      finishReason,
      usage,
      content: accumulatedContent,
      partial: true,
      error: failure.message,
    })
    logDevelopmentEvent("llm.request_failed", {
      operation: "chatbot.send_message",
      model,
      error: failure.message,
    })

    res.removeListener("close", onClose)
    const { code, message } = describeModelFailure(model, failure)
    send("error", { code, message })
    res.end()
  }
}

function describeModelFailure(model: string, error: Error): { code: string; message: string } {
  if (isQuotaError(error)) {
    return {
      code: "CHATBOT_QUOTA_EXCEEDED",
      message:
        `${model} is a free model and its usage allowance is used up for now. ` +
        `Switch to a paid model, or another free one, in Settings.`,
    }
  }
  if (isRateLimitError(error)) {
    return {
      code: "CHATBOT_RATE_LIMITED",
      message:
        `${model} is rate limited and did not answer after retrying. ` +
        `Wait a moment, or switch model in Settings.`,
    }
  }
  return {
    code: "CHATBOT_STREAM_FAILED",
    message: `${model} could not answer: ${error.message}`,
  }
}

export async function prepareLocalChat(userId: string, input: SendMessageInput) {
  const settings = await getUserSettings(userId)
  if (!isLocalProvider(settings.defaultProvider)) {
    throw new ChatbotError("No local provider is selected", "PROVIDER_NOT_LOCAL", 409)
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

function oversizedNotice(name: string, chars: number): string {
  return JSON.stringify({
    error:
      `The ${name} result is ${chars} characters, more than the ${TOOL_RESULT_LIMIT} this chat ` +
      `can read, so none of it was returned.`,
    hint:
      "Ask for less and call again: narrow the arguments, or read one item at a time " +
      "(get_question takes sectionId and a 1-based position).",
  })
}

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

export async function runConfirmedTool(user: ChatUser, input: ExecuteToolInput): Promise<unknown> {
  return executeTool(input.name, input.arguments ?? {}, {
    userId: user.id,
    role: user.role,
    cookie: user.cookie,
  })
}
