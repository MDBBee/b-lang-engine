import { z } from "zod"
import { API_KEY_ENV_PATTERN, LLM_APPLICATIONS, LLM_TASKS } from "../../core/llm/models.js"

const apiKeyEnvSchema = z
  .string()
  .trim()
  .regex(API_KEY_ENV_PATTERN, "The env var name must be upper-case and end in _API_KEY")

/**
 * An admin names a model; they never describe it. Label, vendor, context window,
 * pricing and capabilities all come from OpenRouter when the model is verified —
 * the admin did not build the model and cannot know them reliably.
 */
export const createLlmModelSchema = z.object({
  value: z.string().trim().min(1).max(200),
  /** The API service that handles the call. Only OpenRouter is catalogued today. */
  provider: z.enum(["openrouter"]).default("openrouter"),
  /** Which kind of workload this model serves. */
  application: z.enum(LLM_APPLICATIONS).default("text-vision"),
  apiKeyEnv: apiKeyEnvSchema.default("OPENROUTER_API_KEY"),
})

/** Only operational choices are editable; everything descriptive is Verify's. */
export const updateLlmModelSchema = z
  .object({
    disabledFor: z.array(z.enum(LLM_TASKS)).max(LLM_TASKS.length).optional(),
    /** Lock this model against one account type. The app itself still uses it. */
    proLocked: z.boolean().optional(),
    userLocked: z.boolean().optional(),
    apiKeyEnv: apiKeyEnvSchema.optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "Provide at least one field to change")

export type CreateLlmModelInput = z.infer<typeof createLlmModelSchema>
export type UpdateLlmModelInput = z.infer<typeof updateLlmModelSchema>
