import { Router } from "express"
import type { Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { speakChatSchema, speakSchema } from "./validation.js"
import { speakFinnishText } from "./service.js"

const router = Router()

router.post("/", requireAuth, rateLimitModelCalls(), async (req: AuthRequest, res: Response) => {
  const { text } = speakSchema.parse(req.body)
  res.json(await speakFinnishText(text, req.user!.id))
})

router.post(
  "/chat",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const { text } = speakChatSchema.parse(req.body)
    res.json(await speakFinnishText(text, req.user!.id))
  },
)

export default router
