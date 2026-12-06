import { ZodError } from "zod"
import { Router } from "express"
import type { NextFunction, Response } from "express"
import { requireAuth, requireAdmin, type AuthRequest } from "../../core/auth/middleware.js"
import { updateSettingsSchema, updatePlacementSchema, updateRuntimeFlagsSchema } from "./validation.js"
import { runtimeFlagsView, setRuntimeFlags } from "../../core/runtime-flags.js"
import { resetRateLimits } from "../../core/http/rate-limit.js"
import { authBypassAvailable } from "../../core/config.js"
import { getUserSettings, updateUserSettings, getModelPlacement, updateModelPlacement, SettingsError, CHAT_TASK, GENERATE_TASK } from "./service.js"
import { LLM_PROVIDERS, TTS_PROVIDERS, SERVER_TTS_MODELS } from "../../core/llm/models.js"
import { finnishVoices, type FishVoice as TtsVoiceOption } from "../../core/tts/fish-voices.js"
import { getModelsForTask, getModelsForApplication } from "../../core/llm/catalogue.js"

const router = Router()

/**
 * The voices each TTS model offers.
 *
 * Declared voices come from verification, which reads OpenRouter's speech listing — that
 * is the general case and needs no provider-specific code. Fish Audio is the exception:
 * its `voice` parameter is typed `unknown` rather than an enum because it takes a
 * reference id from Fish's own library, so for a model that declares none, the library is
 * consulted and filtered to Finnish. A model that declares nothing and is not Fish gets
 * an empty list, which the picker shows as "provider default" only.
 */
async function voicesByModel(): Promise<Record<string, TtsVoiceOption[]>> {
  const models = await getModelsForApplication("audio-tts")
  const entries = await Promise.all(
    models.map(async (model) => {
      const declared = (model.declaredTtsParams as { voices?: string[] } | null)?.voices ?? []
      if (declared.length) {
        return [
          model.value,
          declared.map((id) => ({ id, label: id, gender: "unknown" as const, sampleUrl: "" })),
        ] as const
      }
      const fallback = /fish/i.test(model.vendor ?? "") || model.value.startsWith("fish-audio/")
      return [model.value, fallback ? await finnishVoices() : []] as const
    }),
  )
  return Object.fromEntries(entries)
}

// Projected on purpose: the view needs these four, not the probe bookkeeping.
const toOption = (model: Awaited<ReturnType<typeof getModelsForTask>>[number]) => ({
  value: model.value,
  label: model.label,
  // The option lists show who made the model; `provider` is now the API service.
  provider: model.vendor,
  contextWindow: model.contextWindow,
})

router.get("/chatbot-options", requireAuth, async (_req: AuthRequest, res: Response) => {
  res.json({
    providers: LLM_PROVIDERS,
    models: (await getModelsForTask(CHAT_TASK)).map(toOption),
    // The generation pair's own list: fewer models qualify, so it cannot reuse `models`.
    generateModels: (await getModelsForTask(GENERATE_TASK)).map(toOption),
    // Speech has its own provider list, and the server provider its own single voice.
    ttsProviders: TTS_PROVIDERS,
    serverTtsModels: SERVER_TTS_MODELS,
    // TTS models (audio-tts application) for the TTS model setting.
    ttsModels: (await getModelsForApplication("audio-tts")).map(toOption),
    // Voices per TTS model, keyed by model id: each model has its own set and an id
    // from one is invalid on another, so a single shared list would save a wrong value.
    ttsVoicesByModel: await voicesByModel(),
  })
})

// GET /api/settings - Get user settings
router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id
    const settings = await getUserSettings(userId)
    res.json(settings)
  } catch (error) {
    console.error("Get settings error:", error)
    res.status(500).json({
      error: "Internal server error",
      code: "INTERNAL_ERROR",
    })
  }
})

// PATCH /api/settings - Update user settings
router.patch("/", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id
    const input = updateSettingsSchema.parse(req.body)

    const settings = await updateUserSettings(userId, input)

    res.json(settings)
  } catch (error) {
    if (error instanceof SettingsError) {
      res.status(error.status).json({
        error: error.message,
        code: error.code,
      })
    } else if (error instanceof ZodError) {
            res.status(400).json({
        error: error.issues[0]?.message || "Validation failed",
        code: "VALIDATION_ERROR",
      })
    } else {
      console.error("Update settings error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// GET /api/settings/placement - both tiers (read for all, write admin only)
router.get("/placement", requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    res.json(await getModelPlacement())
  } catch (error) {
    console.error("Get placement error:", error)
    res.status(500).json({ error: "Internal server error", code: "INTERNAL_ERROR" })
  }
})

// PATCH /api/settings/placement - admin only
router.patch("/placement", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const input = updatePlacementSchema.parse(req.body)
    res.json(await updateModelPlacement(input))
  } catch (error) {
    if (error instanceof SettingsError) {
      res.status(error.status).json({ error: error.message, code: error.code })
    } else if (error instanceof ZodError) {
            res.status(400).json({ error: error.issues[0]?.message || "Validation failed", code: "VALIDATION_ERROR" })
    } else {
      console.error("Update placement error:", error)
      res.status(500).json({ error: "Internal server error", code: "INTERNAL_ERROR" })
    }
  }
})

/**
 * GET /api/settings/runtime-flags - the load-testing switches.
 *
 * Admin-only in both directions, unlike the rest of this file: these are not a
 * preference but a pair of protections, and whether they are on is not something an
 * ordinary user needs to read. The response says whether the auth switch is even
 * available on this deployment, so the panel can explain itself rather than offer a
 * control that would silently do nothing.
 */
router.get(
  "/runtime-flags",
  requireAuth,
  requireAdmin,
  async (_req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      res.json(await runtimeFlagsView())
    } catch (error) {
      next(error)
    }
  },
)

// PATCH /api/settings/runtime-flags - turn either switch on or off.
router.patch(
  "/runtime-flags",
  requireAuth,
  requireAdmin,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const input = updateRuntimeFlagsSchema.parse(req.body)

      // Refused rather than stored: accepting it would leave the panel showing a switch
      // as "on" while the engine ignores it, which is worse than saying no. The engine
      // gate is `LOAD_TEST_USER_ID` plus a non-production NODE_ENV.
      if (input.authBypassEnabled === true && !authBypassAvailable) {
        res.status(409).json({
          error:
            "Authentication cannot be switched off on this engine. Start it with LOAD_TEST_USER_ID set, outside production.",
          code: "AUTH_BYPASS_UNAVAILABLE",
        })
        return
      }

      await setRuntimeFlags(input)
      // Turning the limiter back on starts everyone from a clean allowance, rather than
      // from counters that kept filling while it was off.
      if (input.rateLimitEnabled === true) resetRateLimits()

      if (input.authBypassEnabled !== undefined) {
        console.warn(
          `[security] authentication bypass turned ${input.authBypassEnabled ? "ON" : "OFF"} by admin ${req.user!.id}`,
        )
      }

      res.json(await runtimeFlagsView())
    } catch (error) {
      next(error)
    }
  },
)

export default router
