import { Router } from "express"
import type { Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import * as service from "./service.js"

const router = Router()

router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const progress = await service.getProgress(req.user!.id)

  if (!progress) {
    res.json({ progress: null })
    return
  }

  res.json({ progress })
})

export default router
