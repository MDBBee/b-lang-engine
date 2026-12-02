import { Router } from "express"
import type { Response } from "express"
import { requireAuth, requireAdmin, type AuthRequest } from "../../core/auth/middleware.js"
import { updateSettingsSchema, updatePlacementSchema } from "./validation.js"
import { getUserSettings, updateUserSettings, getModelPlacement, updateModelPlacement, SettingsError, CHAT_TASK, GENERATE_TASK } from "./service.js"
import { LLM_PROVIDERS, TTS_PROVIDERS, SERVER_TTS_MODELS } from "../../core/llm/models.js"
import { finnishVoices } from "../../core/tts/fish-voices.js"
import { getModelsForTask, getModelsForApplication } from "../../core/llm/catalogue.js"

const router = Router()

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
    // Finnish voices a cloud model can speak in. Read from Fish's public library
    // because OpenRouter publishes none, and empty when it cannot be reached — the rest
    // of the page must still render.
    ttsVoices: await finnishVoices(),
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
    } else if (error instanceof Error && error.name === "ZodError") {
      const zodError = error as any
      res.status(400).json({
        error: zodError.issues?.[0]?.message || "Validation failed",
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
    } else if (error instanceof Error && error.name === "ZodError") {
      const zodError = error as any
      res.status(400).json({ error: zodError.issues?.[0]?.message || "Validation failed", code: "VALIDATION_ERROR" })
    } else {
      console.error("Update placement error:", error)
      res.status(500).json({ error: "Internal server error", code: "INTERNAL_ERROR" })
    }
  }
})

export default router
