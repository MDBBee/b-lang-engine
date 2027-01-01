import { z } from "zod"
import { CHAT_LANGUAGES } from "../../core/llm/chatbot-prompts.js"

const MAX_CONTEXT_CHARACTERS = 100_000

export const sendMessageSchema = z.object({
  content: z.string().min(1, "Message is required").max(10000, "Message too long"),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(50000),
      }),
    )
    .max(100),
  lectureId: z.uuid().optional(),
  contextFileIds: z.array(z.uuid()).max(100).optional(),
  question: z.string().max(5000).optional(),
  vocabulary: z.array(z.string()).max(100).optional(),
  skipContext: z.boolean().optional(),
  language: z.enum(CHAT_LANGUAGES).default("fi"),
  contextItems: z
    .array(
      z.object({
        label: z.string().min(1).max(200),
        body: z.string().min(1).max(20000),
      }),
    )
    .max(50)
    .refine(
      (items) =>
        items.reduce((total, item) => total + item.body.length, 0) <= MAX_CONTEXT_CHARACTERS,
      "Too much is attached to this chat. Remove an item and try again.",
    )
    .optional(),
})

export type SendMessageInput = z.infer<typeof sendMessageSchema>

export const executeToolSchema = z.object({
  name: z.string().min(1).max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
})

export type ExecuteToolInput = z.infer<typeof executeToolSchema>
