import { z } from "zod"

export const sendMessageSchema = z.object({
  content: z.string().min(1, "Message is required").max(10000, "Message too long"),
  history: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().min(1).max(50000),
  })).max(100),
  lectureId: z.string().uuid().optional(),
  contextFileIds: z.array(z.string().uuid()).max(100).optional(),
  question: z.string().max(5000).optional(),
  vocabulary: z.array(z.string()).max(100).optional(),
  skipContext: z.boolean().optional(),
})

export type SendMessageInput = z.infer<typeof sendMessageSchema>
