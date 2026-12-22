import { Router } from "express"
import type { Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { speakChatSchema, speakSchema } from "./validation.js"
import { speakFinnishText } from "./service.js"

const router = Router()

// POST /api/tts - Finnish audio for a short piece of text (grammar-reference pronunciations).
// POST, not GET: a cache miss spends real CPU synthesising the clip.
router.post("/", requireAuth, rateLimitModelCalls(), async (req: AuthRequest, res: Response) => {
  const { text } = speakSchema.parse(req.body)
  res.json(await speakFinnishText(text, req.user!.id))
})

// POST /api/tts/chat - one chunk of an assistant reply, which the browser plays in order.
// Same synthesis and same cache as above; only the length it will accept differs.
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
