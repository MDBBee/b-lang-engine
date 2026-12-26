import { z } from "zod"

export const speakSchema = z.object({
  text: z.string().trim().min(1, "Nothing to speak").max(200, "Text too long to speak"),
})

export const speakChatSchema = z.object({
  text: z.string().trim().min(1, "Nothing to speak").max(600, "Chunk too long to speak"),
})
