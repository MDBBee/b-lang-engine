import { z } from "zod"

/**
 * Shape only. Whether a cloud model exists and is enabled for chat is policy, and
 * policy needs the catalogue table, which a synchronous zod refine cannot query —
 * `updateUserSettings` checks it instead. Ollama model names stay the user's own.
 */
export const updateSettingsSchema = z.discriminatedUnion("defaultProvider", [
  z.object({
    defaultProvider: z.literal("openrouter"),
    defaultModel: z.string().trim().min(1).max(200),
  }),
  z.object({
    defaultProvider: z.literal("ollama"),
    defaultModel: z.string().trim().min(1).max(200),
  }),
])

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>
