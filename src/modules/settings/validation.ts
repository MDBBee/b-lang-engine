import { z } from "zod"

/**
 * Generation and translation run in this engine, which cannot reach a runtime on the
 * visitor's loopback, so neither accepts a local provider. Refused here rather than only
 * filtered out of the picker, following the `proLocked` precedent: the picker is the
 * convenience, the schema is the rule.
 *
 * `defaultProvider` (chat) and `ttsProvider` keep the full list: chat has a real
 * browser-side local path, and a local TTS provider is refused loudly with a 501.
 *
 * Taxi-exam question generation *can* run locally and still does — it is chosen on the
 * generation dialog itself (`taxi-exam/validators/index.ts`), not here.
 */
const engineProviderSchema = z.literal("openrouter")

/**
 * Speech to text has a third option the other tasks do not: the browser itself. It is
 * not in `LLM_PROVIDERS`, so it cannot come through `engineProviderSchema`.
 */
const sttProviderSchema = z.enum(["openrouter", "device", "server"])

const profileSchema = z.object({
  defaultProvider: z.enum(["openrouter", "ollama", "lmstudio"]),
  defaultModel: z.string().trim().min(1).max(200),
  generateProvider: engineProviderSchema.optional(),
  generateModel: z.string().trim().min(1).max(200).optional(),
  translateProvider: engineProviderSchema.optional(),
  // No `min(1)`, unlike every other model field: the translation pool admits only
  // non-reasoning models and may be empty, so the engine legitimately hands the view
  // `translateModel: ""` and the view posts it straight back. Rejecting that would 400
  // every save — including one that only changed a chat model. Empty means "nothing
  // chosen": `translatePair` and the eligibility check below both test truthiness.
  translateModel: z.string().trim().max(200).optional(),
  ttsProvider: z.enum(["openrouter", "ollama", "lmstudio", "server"]).optional(),
  ttsModel: z.string().trim().min(1).max(200).optional(),
  // Allowed to be empty or null, unlike the model: both mean "let the provider pick",
  // and the view round-trips a saved null straight back. A voice id is
  // provider-specific, so its format is not constrained here.
  ttsVoice: z.string().trim().max(200).nullable().optional(),
  ttsVoiceAlt: z.string().trim().max(200).nullable().optional(),
  /**
   * Speech to text. Cloud only, like generation: transcription runs in this engine. No
   * `min(1)` on the model for the `translateModel` reason — the catalogue may hold no
   * `audio-stt` row, so the view legitimately round-trips an empty string.
   */
  sttProvider: sttProviderSchema.optional(),
  sttModel: z.string().trim().max(200).optional(),
})

const pairs = {
  defaultModel: z.string().trim().min(1).max(200),
  generateProvider: engineProviderSchema.optional(),
  generateModel: z.string().trim().min(1).max(200).optional(),
  translateProvider: engineProviderSchema.optional(),
  // No `min(1)`, unlike every other model field: the translation pool admits only
  // non-reasoning models and may be empty, so the engine legitimately hands the view
  // `translateModel: ""` and the view posts it straight back. Rejecting that would 400
  // every save — including one that only changed a chat model. Empty means "nothing
  // chosen": `translatePair` and the eligibility check below both test truthiness.
  translateModel: z.string().trim().max(200).optional(),
  ttsProvider: z.enum(["openrouter", "ollama", "lmstudio", "server"]).optional(),
  ttsModel: z.string().trim().min(1).max(200).optional(),
  // Allowed to be empty or null, unlike the model: both mean "let the provider pick",
  // and the view round-trips a saved null straight back. A voice id is
  // provider-specific, so its format is not constrained here.
  ttsVoice: z.string().trim().max(200).nullable().optional(),
  ttsVoiceAlt: z.string().trim().max(200).nullable().optional(),
  /**
   * Speech to text. Cloud only, like generation: transcription runs in this engine. No
   * `min(1)` on the model for the `translateModel` reason — the catalogue may hold no
   * `audio-stt` row, so the view legitimately round-trips an empty string.
   */
  sttProvider: sttProviderSchema.optional(),
  sttModel: z.string().trim().max(200).optional(),
}

export const updateSettingsSchema = z.discriminatedUnion("defaultProvider", [
  z.object({ defaultProvider: z.literal("openrouter"), ...pairs }),
  z.object({ defaultProvider: z.literal("ollama"), ...pairs }),
  z.object({ defaultProvider: z.literal("lmstudio"), ...pairs }),
])

/**
 * The microphone's own conversion picker. Narrower than a placement save on purpose: it
 * is one app-wide choice, so it carries no tier and no other model.
 */
export const updateSttChoiceSchema = z.object({
  provider: sttProviderSchema,
  // Kept even when the device is converting, because it is still what the fallback uses.
  model: z.string().trim().max(200).default(""),
})

export const updatePlacementSchema = z.object({
  admin: profileSchema,
  public: profileSchema,
})

/**
 * The testing switches. Both optional, so a caller may change one and leave the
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
