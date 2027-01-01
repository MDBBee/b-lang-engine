import { Router } from "express"
import type { Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { translateText } from "./service.js"
import { translateSchema } from "./validation.js"

const router = Router()

router.post("/", requireAuth, rateLimitModelCalls(), async (req: AuthRequest, res: Response) => {
  const input = translateSchema.parse(req.body)
  res.json({ translation: await translateText(req.user!.id, input) })
})

export default router
