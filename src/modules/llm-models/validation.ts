import { z } from "zod"
import { API_KEY_ENV_PATTERN, LLM_APPLICATIONS, LLM_TASKS } from "../../core/llm/models.js"

const apiKeyEnvSchema = z
  .string()
  .trim()
  .regex(API_KEY_ENV_PATTERN, "The env var name must be upper-case and end in _API_KEY")

export const createLlmModelSchema = z.object({
  value: z.string().trim().min(1).max(200),
  provider: z.enum(["openrouter"]).default("openrouter"),
  application: z.enum(LLM_APPLICATIONS).default("text-vision"),
  apiKeyEnv: apiKeyEnvSchema.default("OPENROUTER_API_KEY"),
})

export const updateLlmModelSchema = z
  .object({
    disabledFor: z.array(z.enum(LLM_TASKS)).max(LLM_TASKS.length).optional(),
    proLocked: z.boolean().optional(),
    userLocked: z.boolean().optional(),
    apiKeyEnv: apiKeyEnvSchema.optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "Provide at least one field to change")

export type CreateLlmModelInput = z.infer<typeof createLlmModelSchema>
export type UpdateLlmModelInput = z.infer<typeof updateLlmModelSchema>
