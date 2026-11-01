import { Router } from "express"
import type { Response, NextFunction } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import * as service from "./service.js"

const router = Router()

router.get("/", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const progress = await service.getProgress(req.user!.id)

    if (!progress) {
      res.json({ progress: null })
      return
    }

    res.json({ progress })
  } catch (err) {
    next(err)
  }
})

export default router
