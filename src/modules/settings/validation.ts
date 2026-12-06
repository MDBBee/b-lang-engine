import { z } from "zod"

const profileSchema = z.object({
  defaultProvider: z.enum(["openrouter", "ollama"]),
  defaultModel: z.string().trim().min(1).max(200),
  generateProvider: z.enum(["openrouter", "ollama"]).optional(),
  generateModel: z.string().trim().min(1).max(200).optional(),
  ttsProvider: z.enum(["openrouter", "ollama", "server"]).optional(),
  ttsModel: z.string().trim().min(1).max(200).optional(),
  // Allowed to be empty or null, unlike the model: both mean "let the provider pick",
  // and the view round-trips a saved null straight back. A voice id is
  // provider-specific, so its format is not constrained here.
  ttsVoice: z.string().trim().max(200).nullable().optional(),
  ttsVoiceAlt: z.string().trim().max(200).nullable().optional(),
})

const pairs = {
  defaultModel: z.string().trim().min(1).max(200),
  generateProvider: z.enum(["openrouter", "ollama"]).optional(),
  generateModel: z.string().trim().min(1).max(200).optional(),
  ttsProvider: z.enum(["openrouter", "ollama", "server"]).optional(),
  ttsModel: z.string().trim().min(1).max(200).optional(),
  // Allowed to be empty or null, unlike the model: both mean "let the provider pick",
  // and the view round-trips a saved null straight back. A voice id is
  // provider-specific, so its format is not constrained here.
  ttsVoice: z.string().trim().max(200).nullable().optional(),
  ttsVoiceAlt: z.string().trim().max(200).nullable().optional(),
}

export const updateSettingsSchema = z.discriminatedUnion("defaultProvider", [
  z.object({ defaultProvider: z.literal("openrouter"), ...pairs }),
  z.object({ defaultProvider: z.literal("ollama"), ...pairs }),
])

export const updatePlacementSchema = z.object({
  admin: profileSchema,
  public: profileSchema,
})

/**
 * The load-testing switches. Both optional, so a caller may change one and leave the
 * other alone, but at least one must be present — an empty body would be a silent no-op
 * that still answered 200.
 */
export const updateRuntimeFlagsSchema = z
  .object({
    rateLimitEnabled: z.boolean().optional(),
    authBypassEnabled: z.boolean().optional(),
  })
  .refine(
    (input) => input.rateLimitEnabled !== undefined || input.authBypassEnabled !== undefined,
    { message: "Choose at least one switch to change." },
  )

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>
export type UpdatePlacementInput = z.infer<typeof updatePlacementSchema>
export type UpdateRuntimeFlagsInput = z.infer<typeof updateRuntimeFlagsSchema>