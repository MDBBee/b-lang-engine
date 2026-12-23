import { and, eq, inArray, or } from "drizzle-orm"
import type OpenAI from "openai"
import { db } from "../../core/database/index.js"
import { lectures, lectureFiles } from "../../core/database/schema.js"
import { lectureSharedWith } from "../shares/access.js"
import { LLMError } from "../../core/llm/client.js"
import { isLocalProvider, isRateLimitError } from "../../core/llm/models.js"
import { isQuotaError, LLMClientFactory } from "../../core/llm/factory.js"
import { apiKeyFor, getModelList, getToolCallingChatModels } from "../../core/llm/catalogue.js"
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
import { buildChatbotSystemPrompt, type ChatbotContext } from "../../core/llm/prompts.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import type { Response } from "express"
import type { ExecuteToolInput, SendMessageInput } from "./validation.js"
import { getUserSettings, savedChatModel } from "../settings/service.js"

/**
 * The status belongs here, not on the route.
 *
 * `/prepare-local` answered 409 for anything that was not `INVALID_CONTEXT_FILES` and
 * `/message` answered 404 for the same set, so a missing lecture was a 409 on one route
 * and a 404 on the other. Carrying the status on the error settles it once: the two
 * routes raise the same failures and now report them the same way.
 */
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
          // Read gate, so it matches getUserLectures: own, public, or privately accepted.
          // A recipient who can read the lesson can ask about the lesson.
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
  const model = availableModels.includes(settings.defaultModel)
    ? settings.defaultModel
    : availableModels[0]

  // What the user saved, which is not always what answers: `getUserSettings` replaces a
  // model the catalogue no longer offers them, and the line above replaces one missing
  // from the chat list. Both were silent, so a withdrawn or Pro-locked model looked like
  // the chat simply behaving differently.
  const requested = await savedChatModel(user.id, user.role)
  const switched = requested !== null && requested !== model ? requested : null

  // Tools go only to models whose tool-calling probe passed, and only the ones this
  // user's role allows — a non-admin is never offered an admin tool. Mutating tools
  // are declared so the model can *propose* one; they are never run without a Confirm.
  const toolCapable = new Set(await getToolCallingChatModels())
  const offeredTools = toolsForRole(user.role, { includeWrites: true })
  const declarations = toolDeclarations(offeredTools)

  // One message, one model: the one the user chose. Answering from a substitute hides
  // why the bank went missing, and any ordering here would shift whenever an admin adds,
  // removes or re-probes a model. A failure names the model and says what to do instead.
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
    // One warning, not two: the view holds a single notice, so a second `send` would
    // overwrite the first and hide whichever mattered more.
    const notices = [
      switched
        ? `${switched} is no longer available, so ${model} answered instead.` +
          // A plain user chooses no model at all — theirs is the admin's public-tier
          // choice — so pointing them at Settings would send them to a control they
          // cannot use.
          (user.role === "user" ? "" : " Pick another model in Settings.")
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

/**
 * What to tell the user when their model fails. The model is named because the remedy is
 * theirs — switch models in settings — and the causes need different actions, so they
 * must not collapse into one "all models failed". Retries have already happened by here.
 */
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

/**
 * A result that does not fit is reported, not cut. Slicing JSON mid-structure hands the
 * model invalid data it cannot recognise as incomplete: it then invents the ids it could
 * not see and calls back with them. Being told to ask for less is recoverable.
 */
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
