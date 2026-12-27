import { z } from "zod"

const engineProviderSchema = z.literal("openrouter")

const sttProviderSchema = z.enum(["openrouter", "device", "server"])

const thinkingSchema = z.enum(["low", "medium", "high"])

const tierFieldsSchema = z.object({
  defaultProvider: z.string().trim().max(50).optional(),
  defaultModel: z.string().trim().max(200).optional(),
  defaultThinking: thinkingSchema.optional(),
  generateProvider: z.string().trim().max(50).optional(),
  generateModel: z.string().trim().max(200).optional(),
  generateThinking: thinkingSchema.optional(),
  translateProvider: z.string().trim().max(50).optional(),
  translateModel: z.string().trim().max(200).optional(),
  translateThinking: thinkingSchema.optional(),
  ttsProvider: z.string().trim().max(50).optional(),
  ttsModel: z.string().trim().max(200).optional(),
  ttsVoice: z.string().trim().max(200).nullable().optional(),
  ttsVoiceAlt: z.string().trim().max(200).nullable().optional(),
  sttProvider: z.string().trim().max(50).optional(),
  sttModel: z.string().trim().max(200).optional(),
})

const tiersSchema = z
  .object({
    user: tierFieldsSchema.optional(),
    pro: tierFieldsSchema.optional(),
  })
  .optional()

const pairs = {
  tiers: tiersSchema,
  defaultModel: z.string().trim().min(1).max(200),
  defaultThinking: thinkingSchema.optional(),
  generateProvider: engineProviderSchema.optional(),
  generateModel: z.string().trim().min(1).max(200).optional(),
  generateThinking: thinkingSchema.optional(),
  translateProvider: engineProviderSchema.optional(),
  translateModel: z.string().trim().max(200).optional(),
  translateThinking: thinkingSchema.optional(),
  ttsProvider: z.enum(["openrouter", "ollama", "lmstudio", "server"]).optional(),
  ttsModel: z.string().trim().min(1).max(200).optional(),
  ttsVoice: z.string().trim().max(200).nullable().optional(),
  ttsVoiceAlt: z.string().trim().max(200).nullable().optional(),
  sttProvider: sttProviderSchema.optional(),
  sttModel: z.string().trim().max(200).optional(),
}

export const updateSettingsSchema = z.discriminatedUnion("defaultProvider", [
  z.object({ defaultProvider: z.literal("openrouter"), ...pairs }),
  z.object({ defaultProvider: z.literal("ollama"), ...pairs }),
  z.object({ defaultProvider: z.literal("lmstudio"), ...pairs }),
])

export const updateSttChoiceSchema = z.object({
  provider: sttProviderSchema,
  model: z.string().trim().max(200).default(""),
})

export const updateRuntimeFlagsSchema = z
  .object({
    rateLimitEnabled: z.boolean().optional(),
    authBypassEnabled: z.boolean().optional(),
  })
  .refine(
    (input) => input.rateLimitEnabled !== undefined || input.authBypassEnabled !== undefined,
    { message: "Choose at least one switch to change." },
  )

export const updateServiceFlagsSchema = z.object({
  sttServiceEnabled: z.boolean().optional(),
})

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>
