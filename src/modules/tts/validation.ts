import { z } from "zod"

export const speakSchema = z.object({
  text: z.string().trim().min(1, "Nothing to speak").max(200, "Text too long to speak"),
})

/**
 * One chunk of a chat reply.
 *
 * Three times `speakSchema`, and deliberately a second schema rather than a wider first
 * one: the grammar reference speaks a word or a phrase, and 200 is the right refusal
 * there. A tutor's reply has no predictable length at all, so the browser splits it and
 * sends the pieces — this bounds the piece, not the reply.
 *
 * 600 is a compromise between two costs pulling opposite ways. Synthesis is inline and
 * runs at roughly 2x realtime, so a larger chunk means a longer silence before the first
 * sound; but every chunk spends one of the 20 model calls a user gets per minute, so a
 * smaller one means a long reply is cut off by a 429 partway through.
 */
export const speakChatSchema = z.object({
  text: z.string().trim().min(1, "Nothing to speak").max(600, "Chunk too long to speak"),
})
