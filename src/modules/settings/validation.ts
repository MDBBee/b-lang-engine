import { z } from "zod"

const profileSchema = z.object({
  defaultProvider: z.enum(["openrouter", "ollama"]),
  defaultModel: z.string().trim().min(1).max(200),
  generateProvider: z.enum(["openrouter", "ollama"]).optional(),
  generateModel: z.string().trim().min(1).max(200).optional(),
  ttsProvider: z.enum(["openrouter", "ollama", "server"]).optional(),
  ttsModel: z.string().trim().min(1).max(200).optional(),
})

const pairs = {
  defaultModel: z.string().trim().min(1).max(200),
  generateProvider: z.enum(["openrouter", "ollama"]).optional(),
  generateModel: z.string().trim().min(1).max(200).optional(),
  ttsProvider: z.enum(["openrouter", "ollama", "server"]).optional(),
  ttsModel: z.string().trim().min(1).max(200).optional(),
}

export const updateSettingsSchema = z.discriminatedUnion("defaultProvider", [
  z.object({ defaultProvider: z.literal("openrouter"), ...pairs }),
  z.object({ defaultProvider: z.literal("ollama"), ...pairs }),
])

export const updatePlacementSchema = z.object({
  admin: profileSchema,
  public: profileSchema,
})

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>
export type UpdatePlacementInput = z.infer<typeof updatePlacementSchema>