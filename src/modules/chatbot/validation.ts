import { z } from "zod"
import { CHAT_LANGUAGES } from "../../core/llm/prompts.js"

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
  /** Which language Ope answers in. Finnish unless the student picks otherwise. */
  language: z.enum(CHAT_LANGUAGES).default("fi"),
  // Page-agnostic attachments: the browser sends the item's label and body directly,
  // so any page can attach anything without the engine knowing its kind. A set,
  // possibly of mixed kinds; see ChatbotContext.items.
  contextItems: z
    .array(
      z.object({
        label: z.string().min(1).max(200),
        body: z.string().min(1).max(20000),
      }),
    )
    .max(50)
    .optional(),
})

export type SendMessageInput = z.infer<typeof sendMessageSchema>

/**
 * A tool call the user confirmed. The browser posts back only the name and arguments
 * the engine proposed; the access check and schema validation run again on execution,
 * so a tampered body cannot widen what the caller may do.
 */
export const executeToolSchema = z.object({
  name: z.string().min(1).max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
})

export type ExecuteToolInput = z.infer<typeof executeToolSchema>
