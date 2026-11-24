import { z } from "zod"

/**
 * Shape only. Whether a cloud model exists and is enabled for a task is policy, and
 * policy needs the catalogue table, which a synchronous zod refine cannot query —
 * `updateUserSettings` checks it instead. Ollama model names stay the user's own.
 *
 * The generation pair is optional so the chat panel, which only edits the chat pair,
 * can keep PATCHing two fields without clearing the user's generation choice.
 */
const pairs = {
  defaultModel: z.string().trim().min(1).max(200),
  generateProvider: z.enum(["openrouter", "ollama"]).optional(),
  generateModel: z.string().trim().min(1).max(200).optional(),
}

export const updateSettingsSchema = z.discriminatedUnion("defaultProvider", [
  z.object({ defaultProvider: z.literal("openrouter"), ...pairs }),
  z.object({ defaultProvider: z.literal("ollama"), ...pairs }),
])

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>
