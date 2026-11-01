import { z } from "zod"
import { LLM_MODELS } from "../../core/llm/models.js"

const chatbotModelSchema = z.string().refine(
  (model) => LLM_MODELS.some((option) => option.value === model),
  "Choose a supported chat model",
)

export const updateSettingsSchema = z.discriminatedUnion("defaultProvider", [
  z.object({
    defaultProvider: z.literal("openrouter"),
    defaultModel: chatbotModelSchema,
  }),
  z.object({
    defaultProvider: z.literal("ollama"),
    defaultModel: z.string().trim().min(1).max(200),
  }),
])

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>
