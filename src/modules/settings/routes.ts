import { Router } from "express"
import type { Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { updateSettingsSchema } from "./validation.js"
import { getUserSettings, updateUserSettings, SettingsError } from "./service.js"
import { CHATBOT_MODELS } from "../../core/llm/models.js"

const router = Router()

router.get("/chatbot-options", requireAuth, (_req: AuthRequest, res: Response) => {
  res.json({
    providers: [{ id: "openrouter", name: "OpenRouter" }],
    models: CHATBOT_MODELS,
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

    const settings = await updateUserSettings(
      userId,
      input.defaultProvider,
      input.defaultModel
    )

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
        error: zodError.errors?.[0]?.message || "Validation failed",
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
