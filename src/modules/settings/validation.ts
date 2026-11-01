import { z } from "zod"
import { CHATBOT_MODELS, type AllowedModel } from "../../core/llm/models.js"

const chatbotModelSchema = z.string().refine(
  (model) => CHATBOT_MODELS.includes(model as AllowedModel),
  "Choose a supported chat model",
)

export const updateSettingsSchema = z.object({
  defaultProvider: z.literal("openrouter"),
  defaultModel: chatbotModelSchema,
})

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>
