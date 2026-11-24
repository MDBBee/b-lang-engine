import { Router } from "express"
import type { Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { updateSettingsSchema } from "./validation.js"
import { getUserSettings, updateUserSettings, SettingsError, CHAT_TASK, GENERATE_TASK } from "./service.js"
import { LLM_PROVIDERS } from "../../core/llm/models.js"
import { getModelsForTask } from "../../core/llm/catalogue.js"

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
router.patch("/", requireAuth, async (req: AuthRequest, res: Response) => {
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

export default router
