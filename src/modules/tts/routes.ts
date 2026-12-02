import { Router } from "express"
import type { NextFunction, Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { speakSchema } from "./validation.js"
import { speakFinnishText } from "./service.js"

const router = Router()

// POST /api/tts - Finnish audio for a short piece of text (grammar-reference pronunciations).
// POST, not GET: a cache miss spends real CPU synthesising the clip.
router.post("/", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { text } = speakSchema.parse(req.body)
    res.json(await speakFinnishText(text, req.user!.id))
  } catch (error) {
    next(error)
  }
})

export default router
